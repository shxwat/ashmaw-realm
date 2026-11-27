/**
 * The surface pass: terrain, molten rock, ocean and sky, one ray per pixel.
 *
 * Output is linear HDR radiance in rgb and the hit distance in alpha. Aerial
 * perspective is *not* applied here — the composite pass fogs terrain and
 * meshes together from the depth buffer so a dragon 800 m away sits in the
 * same air as the ridge behind it.
 */
import { LAVA_PATH } from '../../world/Heightfield.js';
import { COMMON, RAY_SETUP } from './common.glsl.js';

let routeDistance = 0;
const lavaRoute = LAVA_PATH.map(([x, z], index) => {
  if (index > 0) {
    const [px, pz] = LAVA_PATH[index - 1];
    routeDistance += Math.hypot(x - px, z - pz);
  }
  return `vec3(${x.toFixed(3)}, ${z.toFixed(3)}, ${routeDistance.toFixed(3)})`;
});

export const WORLD_FRAG = /* glsl */`
${COMMON}
${RAY_SETUP}
in vec2 vUv;

uniform float uQuality;       // 0 low … 1 high: step counts and reflection marching
uniform highp sampler2D tBounds;
uniform sampler2D tRock;
uniform sampler2D tRockNormal;
uniform bool uScannedSurface;
uniform float uPixelAngle;
uniform mat4 uProj;
uniform vec3 uCamFwd;
uniform vec4  uShadowBlob;    // xyz dragon position, w radius

uniform sampler2D tSunShadow;
uniform mat4 uSunShadowMatrix;
uniform vec2 uSunShadowTexel;
uniform bool uHasSunShadow;

#include <packing>

float meshSunVisibility(vec3 p, vec3 n, float distanceToCamera) {
  if (!uHasSunShadow || distanceToCamera > 1600.0) return 1.0;
  vec3 uvz = (uSunShadowMatrix * vec4(p + n * 0.28, 1.0)).xyz;
  vec2 edge = min(uvz.xy, 1.0 - uvz.xy);
  float border = min(edge.x, edge.y);
  if (border <= 0.002 || uvz.z <= 0.0 || uvz.z >= 1.0) return 1.0;
  float lit = 0.0;
  float receiver = uvz.z - 0.00028;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 offset = vec2(float(x), float(y)) * uSunShadowTexel * 2.0;
      float occluder = unpackRGBAToDepth(textureLod(tSunShadow, uvz.xy + offset, 0.0));
      lit += step(receiver, occluder);
    }
  }
  float coverage = smoothstep(0.002, 0.085, border) *
                   (1.0 - smoothstep(1100.0, 1600.0, distanceToCamera));
  return mix(1.0, lit / 9.0, coverage);
}

/* ── ray marching ────────────────────────────────────────────────────── */

/** Clip the ray to the slab of space that can contain land. */
bool landRange(vec3 ro, vec3 rd, out float t0, out float t1) {
  float edge = EXT - EXT / float(textureSize(tField, 0).x);
  vec3 lo = vec3(-edge, -30.0, -edge), hi = vec3(edge, uMaxH + 0.1, edge);
  vec3 inv = 1.0 / (rd + vec3(equal(rd, vec3(0.0))) * 1e-6);
  vec3 a = (lo - ro) * inv, b = (hi - ro) * inv;
  vec3 mn = min(a, b), mx = max(a, b);
  t0 = max(max(mn.x, mn.y), max(mn.z, 0.0));
  t1 = min(mx.x, min(mx.y, mx.z));
  return t1 > t0;
}

// In a bilinear height cell the difference between ray height and ground
// height is a quadratic. Walk occupied tiles front-to-back, then solve the
// first crossing within each candidate cell. Even a grazing ray cannot skip
// a ridge and show the blue ocean behind it.
float nextGridEdge(vec2 cell, vec2 grid, vec2 dir, float span) {
  vec2 edge = (cell + step(vec2(0.0), dir)) * span;
  vec2 dt = vec2(abs(dir.x) < 1e-8 ? 1e12 : (edge.x - grid.x) / dir.x,
                 abs(dir.y) < 1e-8 ? 1e12 : (edge.y - grid.y) / dir.y);
  return max(0.001, min(dt.x, dt.y));
}

float march(vec3 ro, vec3 rd, float t, float end, out bool hit) {
  hit = false;
  int n = textureSize(tField, 0).x;
  int tiles = textureSize(tBounds, 0).x;
  float cellsPerMetre = float(n) / (2.0 * EXT);
  vec2 start = (ro.xz + EXT) * cellsPerMetre - 0.5;
  vec2 dir = rd.xz * cellsPerMetre;
  for (int i = 0; i < 2 * tiles + 2 && t < end; i++) {
    vec2 grid = start + dir * t;
    vec2 tile = clamp(floor((grid + dir * 0.002) / 16.0), vec2(0), vec2(tiles - 1));
    float stop = min(end, t + nextGridEdge(tile, grid, dir, 16.0));
    float hi = texelFetch(tBounds, ivec2(tile), 0).r;
    if (ro.y + min(rd.y * t, rd.y * stop) <= hi + 0.002) {
      for (int j = 0; j < 34 && t < stop; j++) {
        grid = start + dir * t;
        vec2 cell = clamp(floor(grid + dir * 0.002), vec2(0), vec2(n - 2));
        float dt = min(stop - t, nextGridEdge(cell, grid, dir, 1.0));
        ivec2 k = ivec2(cell);
        float h00 = texelFetch(tField, k, 0).r;
        float h10 = texelFetch(tField, k + ivec2(1,0), 0).r;
        float h01 = texelFetch(tField, k + ivec2(0,1), 0).r;
        float h11 = texelFetch(tField, k + ivec2(1,1), 0).r;
        vec2 f = clamp(grid - cell, 0.0, 1.0), uvStep = dir * dt;
        vec2 slope = vec2(h10 - h00, h01 - h00);
        float twist = h00 - h10 - h01 + h11;
        float c = ro.y + rd.y * t - (h00 + dot(slope, f) + twist * f.x * f.y);
        if (c <= 0.0) { hit = true; return t; }
        float b = rd.y * dt - dot(slope, uvStep) - twist * dot(f.yx, uvStep);
        float a = -twist * uvStep.x * uvStep.y;
        // A convex patch may cross twice even when both endpoints are above it.
        if (a + b + c <= 0.0 || (a > 0.0 && b < 0.0 && -b < 2.0 * a)) {
          float disc = b * b - 4.0 * a * c;
          if (disc >= 0.0) {
            float denom = -b + sqrt(disc);
            if (denom >= 2.0 * c) { hit = true; return t + dt * (2.0 * c / denom); }
          }
        }
        t += dt;
      }
    }
    t = stop;
  }
  return end;
}

float sunShadow(vec3 p, vec3 l) {
  if (l.y < -0.02) return 0.0;
  float res = 1.0, t = 2.0;
  for (int i = 0; i < 44; i++) {
    vec3 q = p + l * t;
    float h = q.y - fieldAt(q.xz).r;
    res = min(res, 7.0 * h / t);
    if (res < 0.004 || q.y > uMaxH + RELIEF) break;
    t += clamp(h * 0.7, 2.5 + t * 0.03, 90.0);
  }
  return smoothstep(0.0, 1.0, clamp(res, 0.0, 1.0));
}

vec3 terrainNormal(vec2 xz, float t) {
  float lod = clamp(log2(78.0 / max(t * uPixelAngle, 0.02)), 3.0, 10.0);
  int oct = int(ceil(lod));
  float frac = 1.0 - (float(oct) - lod);
  float e = max(0.03, t * uPixelAngle);
  float c  = terrainHi(xz, oct, frac);
  float hx = terrainHi(xz + vec2(e, 0.0), oct, frac);
  float hz = terrainHi(xz + vec2(0.0, e), oct, frac);
  return normalize(vec3(c - hx, e, c - hz));
}

/* ── molten rock ─────────────────────────────────────────────────────── */

vec2 downhill(vec2 xz) {
  float e = 9.0;
  float gx = fieldAt(xz + vec2(e, 0.0)).g - fieldAt(xz - vec2(e, 0.0)).g;
  float gz = fieldAt(xz + vec2(0.0, e)).g - fieldAt(xz - vec2(0.0, e)).g;
  vec2 g = -vec2(gx, gz);
  return g / (length(g) + 0.35);
}

/** Distance to the nearest cell border, and a per-cell random (Quilez). */
vec2 plates(vec2 x) {
  vec2 n = floor(x), f = fract(x);
  vec2 mg, mr; float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 o = hash22(n + g);
    vec2 r = g + o - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; }
  }
  md = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    vec2 g = mg + vec2(float(i), float(j));
    vec2 o = hash22(n + g);
    vec2 r = g + o - f;
    if (dot(mr - r, mr - r) > 1e-5) md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
  }
  return vec2(md, hash12(n + mg));
}

/** Wrinkled clinker rafts shear apart to expose hotter melt underneath. */
float crustLayer(vec2 p, float core, float fresh) {
  vec2 bend = vec2(vnoise(p * 0.74 + 5.1), vnoise(p * 1.07 - 3.8)) - 0.5;
  vec2 q = p + bend * 1.35;
  float raft = vnoise(q * 1.72);
  float folds = sin(q.y * 14.0 + 4.6 * raft + 2.1 * sin(q.x * 3.0));
  float fracture = abs(vnoise(q + 9.4) - 0.48 + 0.09 * folds);
  float broken = vnoise(q * 2.7 + 12.0);
  float seamWidth = mix(0.015, 0.075, smoothstep(0.32, 0.75, broken));
  float exposed = (1.0 - smoothstep(0.0, seamWidth, fracture))
                * smoothstep(0.17, 0.47, broken);
  float current = smoothstep(0.61, 0.80, raft + folds * 0.045);
  float skin = 0.025 + 0.10 * raft + 0.025 * folds;
  return mix(skin, 0.63 + 0.35 * current, max(exposed, current * core) * fresh);
}

uniform float uLavaTravel;
uniform float uLavaFront;
const vec3 LAVA_ROUTE[${lavaRoute.length}] = vec3[](${lavaRoute.join(', ')});

// The route's z coordinates are strictly increasing. Use arc length along
// it, so a noisy terrain gradient or a still pool cannot reverse the flow.
vec2 lavaCoordinates(vec2 xz) {
  vec3 first = LAVA_ROUTE[0], next = LAVA_ROUTE[1];
  for (int i = 1; i < ${lavaRoute.length - 1}; i++) {
    if (xz.y < next.y) break;
    first = next;
    next = LAVA_ROUTE[i + 1];
  }
  float u = (xz.y - first.y) / (next.y - first.y);
  return vec2(xz.x - mix(first.x, next.x, u), mix(first.z, next.z, u));
}

float eruptionMelt(vec2 channel, float sdf) {
  if (uLavaFront < 0.0) return 0.0;
  float front = uLavaFront - channel.y + vnoise(channel * 0.073) * 11.0 - 4.0;
  float arriving = smoothstep(0.0, 24.0, front);
  float cooling = 1.0 - smoothstep(240.0, 725.0, front);
  float throat = 1.0 - smoothstep(25.0, 140.0, max(channel.y, 0.0));
  float source = throat * smoothstep(0.17, 0.84, uErupt);
  float body = 1.0 - smoothstep(-8.0, 2.0, sdf);
  return max(arriving * cooling, source) * body * smoothstep(0.14, 0.40, uErupt);
}

float lavaHeat(vec2 channel, float sdf, float ventD, float surge) {
  float core = 1.0 - smoothstep(-12.0, 1.0, sdf);
  float fresh = mix(0.76, 1.0, 1.0 - smoothstep(0.10, 0.55, ventD));
  vec2 flow = vec2(channel.x * 0.11, (channel.y - uLavaTravel) * 0.038);
  float crust = crustLayer(flow, core, fresh);
  // The advancing stream breaks through a cooler skin in elongated tongues.
  float hot = vnoise(flow * vec2(1.8, 0.7) + 5.3);
  float stream = mix(0.42, 1.10, smoothstep(0.28, 0.76, hot));
  float expose = surge * (0.44 + 0.56 * core);
  return mix(crust * mix(0.65, 1.04, core), stream, expose);
}

/* ── terrain shading ─────────────────────────────────────────────────── */

struct Surf { vec3 albedo; float rough; float spec; vec3 emit; };

// As layers of grain become smaller than a pixel, converge to their mean to
// keep a moving ridge from boiling on a low resolution render target.
float filteredGrain(vec2 uv, float footprint) {
  float grain = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) {
    float keep = 1.0 - smoothstep(0.20, 1.0, footprint);
    grain += amp * mix(0.5, vnoise(uv), keep);
    uv = M2 * uv * 2.03;
    footprint *= 2.03;
    amp *= 0.5;
  }
  return grain;
}

Surf terrainSurface(vec3 p, vec3 n, float t, vec4 F, vec4 K) {
  Surf s;
  float slope = 1.0 - n.y;
  float footprint = t * uPixelAngle / max(abs(dot(n, normalize(uCamPos - p))), 0.23);
  float n1 = fbm(p.xz * 0.011);
  float n2 = filteredGrain(p.xz * 0.07 + 13.0, footprint * 0.07);
  float n3 = mix(vnoise(p.xz * 0.9), 0.5, smoothstep(0.20, 1.0, footprint * 0.9));
  float concave = clamp((F.g - F.r) * 0.09, -1.0, 1.0);       // + in hollows
  float alt = p.y;
  float ventD = K.b * 1024.0;

  // Basalt: near-black, faintly warm, banded where the flows are stacked.
  float strata = (sin(alt * 0.16 + n1 * 9.0 + n2 * 2.0) * 0.5 + 0.5) * smoothstep(2600.0, 500.0, t) + 0.5 * smoothstep(500.0, 2600.0, t);
  vec3 rock = mix(vec3(0.030, 0.028, 0.028), vec3(0.070, 0.060, 0.052), strata * 0.6 + n2 * 0.4);
  rock = mix(rock, vec3(0.105, 0.085, 0.070), smoothstep(0.55, 0.9, n3) * 0.35);

  // Ash and cinder on anything shallow enough to hold it.
  vec3 ash = mix(vec3(0.050, 0.046, 0.044), vec3(0.092, 0.080, 0.070), n2);
  // Oxidised scoria: the rust-red of the upper cone.
  float red = smoothstep(0.45, 0.75, fbm(p.xz * 0.006 + 40.0)) * smoothstep(560.0, 200.0, ventD);
  ash = mix(ash, vec3(0.150, 0.052, 0.030) * (0.7 + 0.6 * n2), red * 0.8);

  float rocky = smoothstep(0.16, 0.42, slope + (n2 - 0.5) * 0.14);
  vec3 col = mix(ash, rock, rocky);
  float rough = mix(0.95, 0.72, rocky);

  // Moss: the luminous grey-green that takes over old lava. Lowlands, gentle
  // ground, sheltered hollows, and never near anything hot.
  float mossOk = smoothstep(0.30, 0.10, slope)
               * smoothstep(250.0, 110.0, alt) * smoothstep(5.0, 12.0, alt)
               * smoothstep(60.0, 190.0, F.b)
               * smoothstep(380.0, 620.0, ventD);
  // Ground cover grows in irregular patches. Exposed gravel and dry
  // tussocks break up the meadow at metre and centimetre scales.
  float groundCover = mix(n2, vnoise(p.xz * 0.29 + 16.0), 0.36);
  float moss = mossOk * smoothstep(0.30, 0.59, n1 * 0.43 + groundCover * 0.57 + concave * 0.21);
  float grain = mix(vnoise(p.xz * 4.8 + 6.2), 0.5, smoothstep(0.055, 0.24, footprint));
  float gravel = smoothstep(0.59, 0.78, n3 * 0.63 + grain * 0.37);
  vec3 soil = mix(vec3(0.050, 0.037, 0.026), vec3(0.108, 0.080, 0.052), groundCover);
  soil = mix(soil, vec3(0.15, 0.123, 0.089), gravel * 0.47);
  float loam = smoothstep(0.36, 0.10, slope) * smoothstep(6.0, 16.0, alt)
             * smoothstep(210.0, 75.0, alt) * smoothstep(37.0, 145.0, F.b);
  col = mix(col, soil, loam * 0.78);
  vec3 mossCol = mix(vec3(0.039, 0.052, 0.018), vec3(0.123, 0.148, 0.057),
                     groundCover * 0.59 + n3 * 0.25 + grain * 0.16);
  mossCol = mix(mossCol, vec3(0.158, 0.131, 0.065), gravel * 0.50);
  col = mix(col, mossCol, moss);
  rough = mix(rough, 1.0, moss);

  // Snow: thin, wind-scoured, only on the cold high ground away from the vent.
  float snowLine = 172.0 + n1 * 70.0;
  float snow = smoothstep(snowLine, snowLine + 46.0, alt)
             * (1.0 - smoothstep(0.07, 0.22, K.g * 0.625 + (n2 - 0.5) * 0.12))
             * smoothstep(560.0, 720.0, ventD);
  // …greyed where ash has settled on it.
  vec3 snowCol = mix(vec3(0.62, 0.66, 0.72), vec3(0.25, 0.25, 0.26), smoothstep(1100.0, 650.0, ventD) * 0.75);
  col = mix(col, snowCol, snow);
  rough = mix(rough, 0.79, snow);

  // Sulphur crust around the crater.
  float sul = smoothstep(150.0, 70.0, ventD) * smoothstep(0.62, 0.86, fbm(p.xz * 0.05 + 80.0));
  col = mix(col, vec3(0.42, 0.34, 0.08), sul * 0.55);

  // Black-sand shore, wet at the waterline.
  float beach = smoothstep(11.0, 4.5, alt) * smoothstep(0.35, 0.1, slope);
  col = mix(col, vec3(0.022, 0.021, 0.022) * (0.8 + 0.5 * n3), beach);
  float wet = smoothstep(4.6, SEA + 0.1, alt);
  wet = max(wet, smoothstep(9.0, -1.0, F.a) * 0.9);            // river banks
  col *= mix(1.0, 0.55, wet);
  rough = mix(rough, 0.18, wet);

  s.emit = vec3(0.0);

  // Fresh flow field: glassy black crust around the channels, split by a
  // few incandescent cracks close to the melt.
  float apron = smoothstep(70.0, 6.0, F.b);
  if (apron > 0.001) {
    vec3 fresh = vec3(0.016, 0.014, 0.015) * (0.6 + 0.8 * n3);
    // ropy pahoehoe sheen: folds perpendicular to the flow
    float rope = sin(dot(p.xz, downhill(p.xz)) * 1.4 + n2 * 9.0) * 0.5 + 0.5;
    col = mix(col, fresh * (0.7 + 0.6 * rope), apron * 0.9);
    rough = mix(rough, mix(0.30, 0.55, rope), apron * 0.8);
    float heat = smoothstep(20.0, 0.0, F.b);
    if (heat > 0.0) {
      vec2 pl = plates(p.xz * 0.095 + (n2 - 0.5) * 1.45);
      float crack = exp(-pl.x * 38.0) * smoothstep(0.46, 0.72, n2) * smoothstep(0.20, 0.55, pl.y);
      float pulse = 0.85 + 0.15 * sin(uTime * 0.7 + pl.y * 30.0);
      s.emit += blackbody(crack * heat * heat * pulse * 0.95) * uLavaPower * 2.0;
    }
  }

  // Open melt.
  if (F.b < 1.5) {
    float edge = smoothstep(1.5, -1.5, F.b);
    vec2 channel = lavaCoordinates(p.xz);
    float surge = eruptionMelt(channel, F.b);
    float T = lavaHeat(channel, F.b, K.b, surge);
    col = mix(col, vec3(0.012), edge);
    rough = mix(rough, 0.5, edge);
    s.emit = mix(s.emit, blackbody(T) * (3.05 + 1.8 * surge), edge);
  }

  s.albedo = col;
  s.rough = rough;
  s.spec = mix(0.02, 0.05, wet);
  return s;
}

/** Light arriving from nearby melt, as a function of distance to it. */
vec3 lavaLight(float sdf, float y, float hGround) {
  float d = max(sdf, 0.0);
  float g = exp(-d / 18.0) * 0.55 + exp(-d / 90.0) * 0.07;
  g *= exp(-max(y - hGround, 0.0) / 120.0);
  float flick = 0.9 + 0.1 * sin(uTime * 3.1 + sdf * 0.2);
  return vec3(1.0, 0.30, 0.055) * g * flick * uLavaPower * (1.0 + 1.4 * uErupt);
}

/** The vent as a light: the whole upper cone and anything above it glows. */
vec3 ventLight(vec3 p, vec3 n) {
  vec3 d = uVent + vec3(0.0, 40.0, 0.0) - p;
  float r2 = dot(d, d);
  float ndl = clamp(dot(n, normalize(d)) * 0.7 + 0.3, 0.0, 1.0);
  return vec3(1.0, 0.33, 0.07) * ndl * 26000.0 / (r2 + 9000.0) * uLavaPower * (0.5 + 2.6 * uErupt);
}

vec3 fireLight(vec3 p, vec3 n) {
  if (uFire.w < 0.001) return vec3(0.0);
  vec3 c = uFire.xyz + uFireDir * uFireLen * 0.55;
  vec3 d = c - p;
  float r2 = dot(d, d);
  float ndl = clamp(dot(n, normalize(d)) * 0.75 + 0.25, 0.0, 1.0);
  return vec3(1.0, 0.42, 0.10) * ndl * uFire.w * 5200.0 / (r2 + 900.0);
}

vec3 flashLight(vec3 p, vec3 n) {
  if (uFlash.w < 0.001) return vec3(0.0);
  vec3 d = uFlash.xyz - p;
  float r2 = dot(d, d);
  float ndl = clamp(dot(n, normalize(d)) * 0.6 + 0.4, 0.0, 1.0);
  return vec3(0.72, 0.80, 1.0) * ndl * uFlash.w * 90000.0 / (r2 + 40000.0);
}

// Scanned rock projected from three axes to avoid stretching on cliffs.
void rockDetail(vec3 p, float t, vec3 rd, float coverage, inout vec3 n, inout Surf s) {
  float fade = coverage * (1.0 - smoothstep(1450.0, 3800.0, t));
  if (fade < 0.01) return;
  vec3 w = pow(abs(n), vec3(5.0));
  w /= dot(w, vec3(1));
  float footprint = max(t * uPixelAngle / max(abs(dot(n, rd)), 0.26), 0.04);
  float lod = clamp(log2(footprint * 0.027 * float(textureSize(tRock, 0).x)), 0.0, 9.0);
  vec2 ax = p.zy * vec2(0.025, 0.034);
  vec2 ay = (M2 * p.xz) * 0.019;
  vec2 az = p.xy * vec2(0.025, 0.034);
  vec3 tex = textureLod(tRock, ax, lod).rgb * w.x
           + textureLod(tRock, ay, lod).rgb * w.y
           + textureLod(tRock, az, lod).rgb * w.z;
  float density = dot(tex, vec3(0.2126, 0.7152, 0.0722));
  // Keep the larger scan variations but avoid a repeated print on grass.
  s.albedo *= mix(vec3(1), clamp(tex * 11.5, 0.42, 1.85), fade * 0.68);
  s.rough = mix(s.rough, mix(0.92, 0.66, clamp(density * 4.0, 0.0, 1.0)), fade * 0.55);

  float normalFade = 1.0 - smoothstep(1250.0, 1850.0, t);
  if (normalFade > 0.0) {
    vec2 x = textureLod(tRockNormal, ax, lod - 0.5).xy * 2.0 - 1.0;
    vec2 y = textureLod(tRockNormal, ay, lod - 0.5).xy * 2.0 - 1.0;
    vec2 z = textureLod(tRockNormal, az, lod - 0.5).xy * 2.0 - 1.0;
    y = transpose(M2) * y;
    vec3 bump = vec3(0, x.y, x.x * sign(n.x)) * w.x
              + vec3(y.x, 0, y.y) * w.y
              + vec3(z.x * sign(n.z), z.y, 0) * w.z;
    n = normalize(n + (bump - n * dot(n, bump)) * 0.76 * fade * normalFade);
  }
}

// One wind-driven density field anchors the cloud silhouettes and
// their shadows to the same positions across the valley.
float cloudField(vec2 plane) {
  vec2 q = (plane - uWind.xz * uTime * 4.0) * 0.00068;
  vec2 bend = vec2(vnoise(q * 0.61 + 2.0), vnoise(q * 0.69 - 6.0)) - 0.5;
  return vnoise(q + bend * 0.88) * 0.80 + vnoise(q * 2.65 + bend * 1.65) * 0.20;
}

vec3 shadeTerrain(vec3 p, vec3 rd, float t, bool full) {
  vec4 F = fieldAt(p.xz);
  vec4 K = maskAt(p.xz);
  vec3 n = terrainNormal(p.xz, t);
  Surf s = terrainSurface(p, n, t, F, K);
  vec3 baseNormal = n;
  if (full && uScannedSurface) {
    float exposed = mix(0.40, 1.0, smoothstep(0.03, 0.3, 1.0 - n.y));
    exposed *= smoothstep(-2.0, 10.0, F.b);
    rockDetail(p, t, rd, exposed, n, s);
  }

  // Occlusion: large-scale from how far below its blurred neighbourhood the
  // point sits, small-scale from the erosion detail itself.
  float cav = clamp(1.0 - (F.g - F.r) * 0.045, 0.25, 1.15);
  float ao = cav * (0.55 + 0.45 * smoothstep(0.0, 1.0, n.y * 0.5 + 0.55));

  float ndl = max(dot(n, uSunDir), 0.0);
  float sh = ndl > 0.0 && uNight < 0.995
    ? sunShadow(p + baseNormal * (0.8 + 0.004 * t), uSunDir) : 0.0;
  vec2 cloudPlane = p.xz + uSunDir.xz * (1600.0 - p.y) / max(0.15, uSunDir.y);
  float cloudShade = cloudField(cloudPlane);
  sh *= 1.0 - 0.58 * smoothstep(0.47, 0.70, cloudShade);
  if (sh > 0.0 && full) {
    sh *= meshSunVisibility(p, baseNormal, t);
  }
  if (!uHasSunShadow && uShadowBlob.w > 0.0) {
    // The wyrm's shadow, projected along the sun onto whatever is below it.
    vec3 d = p - uShadowBlob.xyz;
    float along = dot(d, -uSunDir);
    float r = length(d + uSunDir * along);
    float soft = uShadowBlob.w * (1.0 + along * 0.012);
    sh *= 1.0 - 0.8 * smoothstep(soft, soft * 0.35, r) * step(0.0, along) * smoothstep(900.0, 200.0, along);
  }
  vec3 sun = sunAt(p.y) * ndl * sh;
  vec3 amb = skyAmbient(n) * ao * 1.27;
  // Bounce off the ground back up under overhangs — keeps crevices from going dead black.
  amb += skyAmbient(vec3(0.0, 1.0, 0.0)) * 0.10 * clamp(-n.y * 0.5 + 0.5, 0.0, 1.0) * s.albedo;

  vec3 hot = lavaLight(F.b, p.y, F.r) * (0.35 + 0.65 * ao)
           + ventLight(p, n) + fireLight(p, n) + flashLight(p, n);

  vec3 col = s.albedo * (sun + amb + hot) + s.emit;

  if (full) {
    // Specular: sky sheen at grazing angles, tighter on wet rock and fresh crust.
    vec3 r = reflect(rd, n);
    float gloss = 1.0 - s.rough;
    float fres = s.spec + (max(gloss, s.spec) - s.spec) * pow(1.0 - max(dot(n, -rd), 0.0), 5.0);
    vec3 env = skyLutBlur(vec3(r.x, max(r.y, 0.02), r.z), mix(5.0, 1.0, gloss));
    env *= mix(0.15, 1.0, smoothstep(-0.1, 0.18, r.y));
    col += env * fres * gloss * gloss * ao * 0.8;
    // Dielectric microfacet reflection. Basalt has a low normal-incidence
    // reflectance, including on a face that points straight at the half-vector.
    vec3 h = normalize(uSunDir - rd);
    float nh = max(dot(n, h), 0.0), nv = max(dot(n, -rd), 0.001);
    float a2 = pow(max(s.rough, 0.22), 4.0);
    float denom = 1.0 + nh * nh * (a2 - 1.0);
    float distribution = a2 / max(denom * denom, 1e-5);  // GGX D times pi
    float visibility = 0.5 / max(0.001,
      ndl * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * ndl * ndl));
    float halfFresnel = s.spec + (1.0 - s.spec) * pow(1.0 - max(dot(-rd, h), 0.0), 5.0);
    col += sunAt(p.y) * sh * ndl * distribution * visibility * halfFresnel;
    // Lava sheen on glassy crust.
    col += lavaLight(F.b, p.y, F.r) * fres * gloss * 0.35;
  }
  return col;
}

/* ── sky ─────────────────────────────────────────────────────────────── */

float stars(vec3 rd) {
  vec3 d = normalize(rd);
  vec2 uv = vec2(atan(d.z, d.x), asin(d.y)) * 190.0;
  vec2 g = floor(uv), f = fract(uv) - 0.5;
  vec2 o = hash22(g) - 0.5;
  float m = hash12(g + 17.0);
  float s = smoothstep(0.09, 0.0, length(f - o * 0.7)) * step(0.86, m);
  float tw = 0.75 + 0.25 * sin(uTime * (1.5 + m * 4.0) + m * 40.0);
  return s * (m - 0.86) * 7.0 * tw;
}

vec3 skyColor(vec3 rd, bool withSun) {
  vec3 col = skyLut(rd);
  float mu = dot(rd, uSunDir);
  vec3 sc = sunAt(2500.0);
  if (withSun) {
    float disc = smoothstep(0.99988, 0.99996, mu);
    col += sc * disc * 220.0 * smoothstep(-0.012, 0.004, rd.y);
    col += sc * (pow(max(mu, 0.0), 900.0) * 3.0 + pow(max(mu, 0.0), 90.0) * 0.22);
  }
  // Stars, drowned by any daylight left in that part of the sky.
  float dark = uNight * smoothstep(0.05, 0.0, dot(col, vec3(0.33)));
  col += vec3(0.75, 0.85, 1.0) * stars(rd) * dark * smoothstep(0.0, 0.18, rd.y) * 0.5;

  // High cirrus: one thin sheet, lit from below once the sun is down.
  if (rd.y > 0.012) {
    float tc = (9000.0 - uCamPos.y) / rd.y;
    vec2 cp = (uCamPos.xz + rd.xz * tc) * 0.000055 + uWind.xz * uTime * 0.0016;
    float c = fbm(cp * vec2(1.0, 2.6)) * 0.62 + fbm(cp * 3.1 + 4.0) * 0.38;
    c = smoothstep(0.50, 0.86, c) * smoothstep(0.012, 0.16, rd.y);
    vec3 lit = sc * (0.30 + 1.9 * pow(max(mu, 0.0), 3.0)) + skyLutBlur(vec3(0.0, 1.0, 0.0), 4.0) * 0.9;
    col = mix(col, lit, c * 0.55);
  }
  // The underside of the lower clouds is in shade. The thin rim catches
  // direct light, with a softer highlight when the camera faces the sun.
  if (rd.y > 0.024 && uCamPos.y < 1599.0) {
    vec2 plane = uCamPos.xz + rd.xz * ((1600.0 - uCamPos.y) / rd.y);
    float density = cloudField(plane);
    float opacity = smoothstep(0.53, 0.78, density) * smoothstep(0.036, 0.19, rd.y);
    if (opacity > 0.001) {
      float towardSun = cloudField(plane + uSunDir.xz * 260.0);
      float rim = clamp((density - towardSun) * 3.3 + 0.16, 0.06, 1.0);
      float silver = pow(max(mu, 0.0), 18.0) * (1.0 - smoothstep(0.55, 0.74, density));
      vec3 cloud = skyLutBlur(vec3(0.0, 1.0, 0.0), 4.0) * (0.70 - 0.32 * opacity)
                 + sc * (rim * 0.39 + silver * 0.78);
      col = mix(col, cloud, opacity * (0.72 - 0.14 * uNight));
    }
  }
  return col;
}

/* ── ocean ───────────────────────────────────────────────────────────── */

vec3 waveNormal(vec2 p, float t) {
  // Directional swell + chop, analytic gradient. Amplitude fades with distance
  // so the horizon does not alias into glitter noise.
  float fade = 1.0 / (1.0 + t * t * 0.000004);
  vec2 g = vec2(0.0);
  vec2 d = normalize(vec2(0.8, 0.6));
  float f = 0.048, a = 1.24;
  for (int i = 0; i < 6; i++) {
    float ph = dot(p, d) * f - uTime * sqrt(f * 9.8);
    ph += 0.78 * sin(dot(p, vec2(-d.y, d.x)) * f * 0.23 + float(i));
    g += d * (cos(ph) + 0.28 * cos(2.0 * ph)) * a * f;
    d = M2 * d; d = normalize(d + vec2(0.13, -0.07));
    f *= 1.72; a *= 0.60;
  }
  vec3 nd = noised(p * 0.9 + uTime * vec2(0.4, 0.3));
  vec3 nd2 = noised(p * 2.7 - uTime * vec2(0.5, 0.2));
  g += (nd.yz * 0.10 + nd2.yz * 0.05) * fade;
  g *= mix(0.32, 1.0, fade);
  return normalize(vec3(-g.x, 1.0, -g.y));
}

vec3 shadeOcean(vec3 p, vec3 rd, float t) {
  vec4 F = fieldAt(p.xz);
  float depth = SEA - F.r;                                     // metres of water
  vec3 n = waveNormal(p.xz, t);
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), smoothstep(1.5, 0.0, depth) * 0.7));

  float ndv = max(dot(n, -rd), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 r = reflect(rd, n);
  r.y = abs(r.y) + 0.01;
  r = normalize(r);

  // Reflection: sky, then whatever land the reflected ray actually reaches.
  vec3 refl = skyColor(r, false);
  float rt0, rt1;
  if (uQuality > 0.4 && landRange(p + vec3(0.0, 0.3, 0.0), r, rt0, rt1)) {
    bool rh;
    float rt = march(p + vec3(0.0, 0.3, 0.0), r, max(rt0, 1.0), min(rt1, 2600.0), rh);
    if (rh) {
      vec3 q = p + r * rt;
      vec4 QF = fieldAt(q.xz);
      vec3 land = vec3(0.04) * skyAmbient(vec3(0.0, 1.0, 0.0))
                + lavaLight(QF.b, q.y, QF.r) * 0.05
                + (QF.b < 1.0 ? blackbody(0.75) * uLavaPower * 2.4 : vec3(0.0));
      refl = applyFog(land, p, r, rt);
    }
  }
  // Sun glitter.
  float sh = uSunDir.y > -0.02 ? 1.0 : 0.0;
  float nh = max(dot(n, normalize(uSunDir - rd)), 0.0);
  refl += sunAt(0.0) * sh * (pow(nh, 420.0) * 26.0 + pow(nh, 60.0) * 0.6);
  // The vent and the lava glow reach across the water as a broken column of light.
  vec3 toV = normalize(uVent + vec3(0.0, 120.0, 0.0) - p);
  float vg = pow(max(dot(r, toV), 0.0), 26.0);
  refl += vec3(1.0, 0.34, 0.08) * vg * uLavaPower * (0.35 + 2.4 * uErupt);
  vec3 toF = normalize(uFlash.xyz - p);
  refl += vec3(0.7, 0.8, 1.0) * pow(max(dot(r, toF), 0.0), 12.0) * uFlash.w * 1.5;

  // Water body: black sand showing through the shallows, absorbing to deep teal.
  vec3 amb = skyAmbient(vec3(0.0, 1.0, 0.0));
  vec3 deep = vec3(0.010, 0.030, 0.040) * amb * 3.0;
  vec3 bed = vec3(0.030, 0.030, 0.032) * (amb + sunAt(0.0) * max(uSunDir.y, 0.0));
  vec3 absorb = exp(-max(depth, 0.0) * vec3(0.55, 0.20, 0.14));
  vec3 body = mix(deep, bed, absorb);
  body += lavaLight(F.b, SEA, SEA) * 0.03;

  vec3 col = mix(body, refl, fres);

  // Surf: a moving foam line where the swell runs up the sand.
  float run = sin(depth * 2.2 - uTime * 0.9 + vnoise(p.xz * 0.05) * 6.0) * 0.5 + 0.5;
  float foam = smoothstep(1.6, 0.15, depth) * (0.35 + 0.65 * run);
  foam += smoothstep(0.5, 0.0, depth) * 0.6;
  vec2 wash = p.xz * 0.21 + vec2(0.14, -0.19) * uTime;
  float lace = vnoise(wash + vnoise(wash * 0.32));
  foam *= smoothstep(0.22, 0.64, lace + run * 0.15);
  foam += 0.32 * smoothstep(0.65, 0.92, run) * smoothstep(0.48, 0.72, lace)
        * (1.0 - smoothstep(1.0, 4.5, depth));
  foam = clamp(foam, 0.0, 1.0) * smoothstep(-0.2, 0.3, depth);
  vec3 foamCol = vec3(0.62) * (amb * 1.6 + sunAt(0.0) * max(uSunDir.y, 0.0) + lavaLight(F.b, SEA, SEA) * 0.4);
  col = mix(col, foamCol, foam * 0.85);
  return col;
}

/* ── main ────────────────────────────────────────────────────────────── */

void main() {
  vec3 ro = uCamPos;
  vec3 rd = rayDir(vUv);

  float tSea = rd.y < -1e-4 && ro.y > SEA ? (SEA - ro.y) / rd.y : 1e9;
  if (tSea < 1e8) {
    vec2 shore = ro.xz + rd.xz * tSea;
    if (max(abs(shore.x), abs(shore.y)) < EXT && maskAt(shore).a < 0.015) tSea = 1e9;
  }
  float t0, t1;
  bool hit = false;
  float t = 1e9;
  if (landRange(ro, rd, t0, t1)) {
    t = march(ro, rd, max(t0, 0.5), min(t1, tSea), hit);
  }

  vec3 col;
  float dist;
  if (hit && t < tSea) {
    vec3 p = ro + rd * t;
    col = shadeTerrain(p, rd, t, true);
    dist = t;
  } else if (tSea < 1e8) {
    vec3 p = ro + rd * tSea;
    col = shadeOcean(p, rd, tSea);
    dist = tSea;
  } else {
    col = skyColor(rd, true);
    dist = 60000.0;
  }
  float viewZ = max(dist * dot(rd, uCamFwd), 0.001);
  float ndc = uProj[3][2] / viewZ - uProj[2][2];
  gl_FragDepth = dist >= 59000.0 ? 1.0 : clamp(ndc * 0.5 + 0.5, 0.0, 0.999999);
  gl_FragColor = vec4(col, min(dist, 60000.0));
}
`;
