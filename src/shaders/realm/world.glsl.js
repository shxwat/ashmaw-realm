/**
 * The surface pass: terrain, molten rock, ocean and sky, one ray per pixel.
 *
 * Output is linear HDR radiance in rgb and the hit distance in alpha. Aerial
 * perspective is *not* applied here — the composite pass fogs terrain and
 * meshes together from the depth buffer so a dragon 800 m away sits in the
 * same air as the ridge behind it.
 */
import { LAVA_PATH, WORLD, VILLAGE_LANES } from '../../world/Heightfield.js';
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
uniform sampler2D tWoodland;
uniform sampler2D tWoodlandNormal;
uniform bool uWoodlandScan;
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
  // Bilinear PCF: each tap blends the four surrounding depth comparisons
  // by its sub-texel position, so shadow edges on the terrain are smooth
  // ramps instead of the staircase of nearest-texel comparisons.
  float receiver = uvz.z - 0.00028;
  vec2 texel = uSunShadowTexel;
  float lit = 0.0;
  for (int y = 0; y < 2; y++) {
    for (int x = 0; x < 2; x++) {
      vec2 uv = uvz.xy + (vec2(float(x), float(y)) * 2.0 - 1.0) * texel * 1.25;
      vec2 st = uv / texel - 0.5;
      vec2 f = fract(st);
      vec2 base = (floor(st) + 0.5) * texel;
      float s00 = step(receiver, unpackRGBAToDepth(textureLod(tSunShadow, base, 0.0)));
      float s10 = step(receiver, unpackRGBAToDepth(textureLod(tSunShadow, base + vec2(texel.x, 0.0), 0.0)));
      float s01 = step(receiver, unpackRGBAToDepth(textureLod(tSunShadow, base + vec2(0.0, texel.y), 0.0)));
      float s11 = step(receiver, unpackRGBAToDepth(textureLod(tSunShadow, base + texel, 0.0)));
      lit += mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
    }
  }
  float coverage = smoothstep(0.002, 0.085, border) *
                   (1.0 - smoothstep(1100.0, 1600.0, distanceToCamera));
  return mix(1.0, lit * 0.25, coverage);
}

/* ── ray marching ────────────────────────────────────────────────────── */

/** Clip the ray to the slab of space that can contain land. */
bool landRange(vec3 ro, vec3 rd, out float t0, out float t1) {
  float edge = EXT - EXT / float(textureSize(tField, 0).x);
  // The lava channel keeps the sea open where it enters the water, and its
  // bed there lies well below -30 m. A shallower slab let those rays miss
  // the ground entirely and paint the sky as a white disc on the hillside.
  vec3 lo = vec3(-edge, -260.0, -edge), hi = vec3(edge, uMaxH + 0.1, edge);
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
  // Smooth base by finite differences, erosion detail analytically.
  float e = max(0.25, t * uPixelAngle);
  float c  = heightSmooth(xz);
  float hx = heightSmooth(xz + vec2(e, 0.0));
  float hz = heightSmooth(xz + vec2(0.0, e));
  float amp = textureLod(tMask, fieldUv(xz), 0.0).r * RELIEF;
  vec2 detail = erodeD(xz * (1.0 / 150.0), oct, frac).yz * (amp / 150.0);
  vec2 slope = vec2(hx - c, hz - c) / e + detail;
  return normalize(vec3(-slope.x, 1.0, -slope.y));
}

/* ── molten rock ─────────────────────────────────────────────────────── */

uniform float uLavaTravel;
uniform float uLavaFront;
const vec3 LAVA_ROUTE[${lavaRoute.length}] = vec3[](${lavaRoute.join(', ')});
const vec2 LAKE_CENTER = vec2(${WORLD.lavaLake.x}.0, ${WORLD.lavaLake.z}.0);
const float LAKE_RADIUS = ${(WORLD.lavaLake.radius * 0.86).toFixed(3)};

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

// A slow, dark crust rides on a faster inner current. Wavelengths are
// expressed in metres and filtered by the ray's surface footprint.
float lavaSurface(vec2 channel, float sdf, float footprint, float surge,
                  out float clinker, out float folds) {
  float bankDistance = max(0.0, -sdf);
  float core = smoothstep(1.6, 7.4, bankDistance);
  vec2 p = vec2(channel.x, channel.y - uLavaTravel * mix(0.63, 1.0, core));
  float shear = vnoise(vec2(p.x * 0.113, p.y * 0.052) + 6.8);
  float bend = vnoise(vec2(p.x * 0.28, p.y * 0.069) - 9.1);
  vec2 q = vec2(p.x + (shear - 0.5) * 6.1, p.y + (bend - 0.5) * 6.3);
  float drift = vnoise(q * vec2(0.18, 0.113));
  float stretched = vnoise(q * vec2(0.34, 0.074) + 14.0);
  float fine = mix(vnoise(q * vec2(0.96, 0.54) - 4.0), 0.50,
                   smoothstep(0.30, 1.48, footprint));
  float throat = 1.0 - smoothstep(40.0, 145.0, abs(channel.y));
  float rift = abs(drift - 0.49 + 0.13 * (stretched - 0.5));
  float fissure = 1.0 - smoothstep(0.016 + footprint * 0.008,
                                   0.065 + footprint * 0.021, rift);
  // Melt loses heat with every metre it travels, so the crust closes over
  // more of the surface downstream and only seams and the core stay open.
  float age = smoothstep(-390.0, 180.0, channel.y);   // crater (z -470) → lake (z 160)
  float cooling = smoothstep(0.27, 0.74, drift * 0.62 + stretched * 0.38
                           + (1.0 - core) * 0.28 - surge * 0.24 + age * 0.26);
  folds = (fine - 0.50) * 1.6 * smoothstep(0.28, 0.70, stretched);
  clinker = clamp(cooling * (1.0 - fissure * (0.53 + 0.32 * core)), 0.0, 1.0);

  // Keep a connected body of dark red melt at the centre. The hottest
  // openings are the folds and torn seams in that body.
  float stream = 0.34 + 0.22 * core + 0.17 * stretched + 0.10 * fine + 0.09 * throat;
  float hot = stream + (0.057 * folds + 0.095 * fissure) * (0.40 + 0.60 * core);
  float crust = 0.044 + 0.21 * core + 0.12 * fissure + 0.06 * fine;
  float heat = mix(hot, crust, clinker * 0.92) * (1.0 - 0.22 * age) + surge * (0.19 + core * 0.13);
  return heat * mix(0.78, 1.0, smoothstep(0.15, 3.8, bankDistance));
}

// Floating crust breaks into slabs as the lake circulates. The open feeder
// stays fluid and plates cool as they peel away into the broader basin.
float lakeSurface(vec2 local, float sdf, float footprint, float surge, out float crust) {
  vec2 drifted = local - vec2(0.052, 0.093) * uLavaTravel;
  vec2 shear = vec2(vnoise(drifted * 0.034), vnoise(drifted * 0.037 + 11.4)) - 0.5;
  vec2 fray = vec2(vnoise(drifted * 0.17 + 4.9), vnoise(drifted * 0.19 - 2.3)) - 0.5;
  vec2 p = (drifted + shear * 21.2 + fray * 3.2) / vec2(23.0, 26.0);
  vec2 cell = floor(p), q = fract(p);
  float first = 9.0, second = 9.0;
  vec2 tile = cell;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 center = g + 0.12 + hash22(cell + g) * 0.76;
    float d = dot(center - q, center - q);
    if (d < first) {
      second = first;
      first = d; tile = cell + g;
    } else if (d < second) {
      second = d;
    }
  }
  float joint = sqrt(second) - sqrt(first);
  float plate = hash12(tile + 6.2);
  float lap = vnoise(drifted * 0.11 + 9.8);
  float hotWidth = 0.007 + 0.024 * lap * lap + 0.013 * surge;
  float aa = clamp(footprint / 26.0, 0.005, 0.064);
  float split = 1.0 - smoothstep(hotWidth - aa, hotWidth + aa, joint);
  float inlet = smoothstep(19.0, 58.0, -local.y) * (1.0 - smoothstep(3.0, 14.0, abs(local.x - local.y * 0.34)));
  float tear = smoothstep(0.66 - surge * 0.055, 0.91, lap + plate * 0.12) * smoothstep(0.51, 0.85, plate);
  float shore = exp(-max(-sdf, 0.0) * 0.62) * 0.38 * smoothstep(0.29, 0.69, lap);
  float glow = smoothstep(0.19, 0.74, lap + fray.x * 0.20);
  float opening = max(max(inlet, shore), max(split * (0.25 + 0.70 * glow), tear * 0.82));
  crust = 1.0 - opening;
  float grain = vnoise(drifted * 0.23 + shear * 3.2);
  float slag = 0.060 + 0.095 * plate + grain * 0.10;
  float melt = 0.60 + lap * 0.24 + 0.10 * surge;
  return mix(slag, melt, opening);
}

// Basalt remains almost black until it is hot enough to glow; a modest rise
// in temperature changes both its colour and the radiated energy.
vec3 meltRadiance(float heat) {
  float t = clamp(heat, 0.0, 1.18);
  return vec3(2.50 * t * t, 0.87 * t * t * t, 0.20 * pow(t, 5.0))
       * smoothstep(0.09, 0.32, t);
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

float laneCoverage(vec2 xz) {
  vec2 fromWell = xz - vec2(${WORLD.village.x.toFixed(1)}, ${WORLD.village.z.toFixed(1)});
  if (dot(fromWell, fromWell) > 250.0 * 250.0) return 0.0;
  const vec2 directions[${VILLAGE_LANES.length}] = vec2[](
    ${VILLAGE_LANES.map(angle => `vec2(${Math.cos(angle).toFixed(7)}, ${Math.sin(angle).toFixed(7)})`).join(', ')}
  );
  float edgeNoise = vnoise(xz * 0.68);
  float track = 0.0;
  for (int i = 0; i < ${VILLAGE_LANES.length}; i++) {
    vec2 direction = directions[i];
    float along = dot(fromWell, direction);
    float side = dot(fromWell, vec2(-direction.y, direction.x));
    side -= sin(along * 0.048 + float(i)) * smoothstep(0.0, 38.0, along) * 1.65;
    float fade = smoothstep(-3.0, 8.0, along) * (1.0 - smoothstep(112.0, 147.0, along));
    track = max(track, (1.0 - smoothstep(1.25, 3.45, abs(side) + edgeNoise)) * fade);
  }
  vec2 toBridge = normalize(vec2(-220.0, -30.0));
  float bearing = dot(fromWell, toBridge);
  float offset = dot(fromWell, vec2(-toBridge.y, toBridge.x)) - 4.0 * sin(bearing * 0.028);
  float approach = smoothstep(-4.0, 8.0, bearing) * (1.0 - smoothstep(208.0, 231.0, bearing));
  track = max(track, (1.0 - smoothstep(1.65, 3.9, abs(offset) + edgeNoise)) * approach);
  float plaza = 1.0 - smoothstep(6.0, 13.0 + edgeNoise * 2.1, length(fromWell));
  return max(track, plaza);
}

Surf terrainSurface(vec3 p, vec3 n, float t, vec4 F, vec4 K) {
  Surf s;
  float slope = 1.0 - n.y;
  float footprint = t * uPixelAngle / max(abs(dot(n, normalize(uCamPos - p))), 0.23);
  float n1 = fbm(p.xz * 0.011);
  float n2 = filteredGrain(p.xz * 0.07 + 13.0, footprint * 0.07);
  // Rotated and warped: thresholded value noise on the raw xz grid shows
  // its square lattice as a checkerboard of moss and gravel.
  vec2 warp = vec2(n1, n2) * 2.3;
  float n3 = mix(vnoise(M2 * p.xz * 0.9 + warp), 0.5, smoothstep(0.20, 1.0, footprint * 0.9));
  float concave = clamp((F.g - F.r) * 0.09, -1.0, 1.0);       // + in hollows
  float alt = p.y;
  float ventD = K.b * 1024.0;

  // Basalt: near-black, faintly warm, banded where the flows are stacked.
  float strata = (sin(alt * 0.16 + n1 * 9.0 + n2 * 2.0) * 0.5 + 0.5) * smoothstep(2600.0, 500.0, t) + 0.5 * smoothstep(500.0, 2600.0, t);
  vec3 rock = mix(vec3(0.030, 0.028, 0.028), vec3(0.070, 0.060, 0.052), strata * 0.6 + n2 * 0.4);
  rock = mix(rock, vec3(0.105, 0.085, 0.070), smoothstep(0.55, 0.9, n3) * 0.35);

  // Eroded basalt reveals beds of different thickness. Break up the layer
  // edges along the strike so the rock reads as outcrops instead of banding.
  float bedding = p.y + (n1 - 0.5) * 41.0 + (n2 - 0.5) * 8.0;
  float seam = abs(sin(bedding * 0.41 + sin(bedding * 0.11) * 1.5));
  float fraction = 1.0 - smoothstep(0.42, 2.3, footprint);
  // Only some bedding planes weather out, and each one is broken along its
  // strike. Every plane drawn everywhere read as contour lines on a map.
  float bed = floor((bedding * 0.41 + sin(bedding * 0.11) * 1.5) / 3.14159);
  float showsBed = step(0.55, hash12(vec2(bed, 7.3)));
  float broken = smoothstep(0.35, 0.65, vnoise(M2 * p.xz * 0.09 + bed * 3.7));
  float exposedSeams = (1.0 - smoothstep(0.06, 0.31, seam)) * fraction * smoothstep(0.12, 0.67, slope)
                     * showsBed * broken;
  float oxidation = smoothstep(0.58, 0.81, n2 + (n3 - 0.5) * 0.34) * (1.0 - exposedSeams);
  rock = mix(rock, vec3(0.080, 0.050, 0.034), oxidation * 0.42);
  rock *= 1.0 - 0.30 * exposedSeams;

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
               * smoothstep(22.0, 95.0, F.b)
               * smoothstep(380.0, 620.0, ventD);
  // Ground cover grows in irregular patches. Exposed gravel and dry
  // tussocks break up the meadow at metre and centimetre scales.
  float groundCover = mix(n2, vnoise(M2 * (p.xz * 0.29) + 16.0 + warp * 0.6), 0.36);
  float moss = mossOk * smoothstep(0.30, 0.59, n1 * 0.43 + groundCover * 0.57 + concave * 0.21);
  float grain = mix(vnoise(M2 * p.xz * 4.8 + 6.2 + warp), 0.5, smoothstep(0.055, 0.24, footprint));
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
             * smoothstep(560.0, 720.0, ventD)
             // Melt never sits beside snow, and a flat summit above the
             // line holds wind-scoured patches, not a clean white disc.
             * smoothstep(45.0, 170.0, F.b)
             * smoothstep(0.30, 0.62, n2 * 0.55 + n3 * 0.25 + slope * 0.9 + (n1 - 0.5) * 0.4);
  // …greyed where ash has settled on it.
  vec3 snowCol = mix(vec3(0.62, 0.66, 0.72), vec3(0.25, 0.25, 0.26), smoothstep(1100.0, 650.0, ventD) * 0.75);
  col = mix(col, snowCol, snow);
  rough = mix(rough, 0.79, snow);

  // Sulphur crust around the crater.
  float sul = smoothstep(150.0, 70.0, ventD) * smoothstep(0.62, 0.86, fbm(p.xz * 0.05 + 80.0));
  col = mix(col, vec3(0.42, 0.34, 0.08), sul * 0.55);

  // The storm swash leaves a dark damp stripe at the bottom of each
  // black-sand cove. Bare basalt headlands keep their fractured surfaces.
  float beach = (1.0 - smoothstep(6.5, 13.5 + 4.5 * n2, alt))
               * (1.0 - smoothstep(0.09, 0.31, slope));
  vec3 sand = mix(vec3(0.022, 0.021, 0.021), vec3(0.071, 0.058, 0.045), n2 * 0.65 + n3 * 0.35);
  col = mix(col, sand, beach);
  float wet = (1.0 - smoothstep(SEA + 0.08, 4.1 + n2 * 2.2, alt)) * (0.55 + beach * 0.45);
  wet = max(wet, smoothstep(8.0, -1.0, F.a) * 0.80);
  col *= mix(1.0, 0.54, wet);
  rough = mix(rough, 0.34, wet);

  s.emit = vec3(0.0);

  // The channel sits inside cooled, fractured clinker. Irregular blocks
  // of this old crust are visible above the quieter red edges of the flow.
  if (F.b < 58.0) {
    vec2 channel = lavaCoordinates(p.xz);
    float apron = 1.0 - smoothstep(3.0, 58.0, F.b);
    vec3 cinder = mix(vec3(0.009, 0.008, 0.008), vec3(0.037, 0.026, 0.021), n3);
    float terrace = vnoise(channel * vec2(0.19, 0.46) + 17.0);
    col = mix(col, cinder * mix(0.78, 1.40, terrace), apron * 0.89);
    rough = mix(rough, 0.76, apron * 0.82);

    // Pull the narrow extrusion mask into its banks softly. Its signed
    // distance is bilinear in the terrain bake; transition at pixel scale.
    float edgeWidth = clamp(0.55 + footprint * 0.55, 0.55, 2.8);
    float edge = 1.0 - smoothstep(-edgeWidth, edgeWidth, F.b);
    if (edge > 0.001) {
      float surge = eruptionMelt(channel, F.b);
      float clinker, folds;
      float temperature = lavaSurface(channel, F.b, footprint, surge, clinker, folds);
      vec2 lake = p.xz - LAKE_CENTER;
      float inBasin = 1.0 - smoothstep(LAKE_RADIUS - 3.0, LAKE_RADIUS + 1.5, length(lake));
      if (inBasin > 0.001) {
        float slab;
        float lakeHeat = lakeSurface(lake, F.b, footprint, surge, slab);
        temperature = mix(temperature, lakeHeat, inBasin);
        clinker = mix(clinker, slab, inBasin);
      }
      vec3 slag = mix(cinder, vec3(0.042, 0.037, 0.035) * (0.68 + 0.61 * terrace), inBasin);
      col = mix(col, slag * mix(0.63 + 0.10 * folds, 1.10, clinker), edge);
      rough = mix(rough, mix(0.38, 0.81, clinker), edge);
      s.emit = meltRadiance(temperature) * edge;
    }
  }

  s.albedo = col;
  s.rough = rough;
  s.spec = mix(0.02, 0.05, wet);
  return s;
}

/** Light arriving from nearby melt, as a function of distance to it. */
vec3 lavaLight(float sdf, float y, float hGround) {
  float d = max(sdf, 0.0);
  float g = exp(-d / 7.0) * 0.66 + exp(-d / 26.0) * 0.075;
  g *= exp(-max(y - hGround, 0.0) / 37.0);
  return vec3(1.0, 0.21, 0.043) * g * uLavaPower;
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
  vec3 d = towardFlash(p);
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
  // The scan is a warm sandstone; taking mostly its luminance keeps the
  // fracture detail without dyeing the basalt the colour of clay.
  vec3 scan = mix(vec3(density), tex, 0.30);
  s.albedo *= mix(vec3(1), clamp(scan * 11.5, 0.55, 1.55), fade * 0.52);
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

// Photo-scanned earth is resolved only across ground within walking
// distance. Keep the regional vegetation and volcanic soils underneath.
void woodlandDetail(vec3 p, float t, vec4 field, vec2 dx, vec2 dy, inout vec3 n, inout Surf s) {
  float cover = (1.0 - smoothstep(38.0, 110.0, t))
              * smoothstep(0.64, 0.93, n.y) * smoothstep(30.0, 115.0, field.b)
              * smoothstep(5.0, 17.0, p.y) * (1.0 - smoothstep(122.0, 190.0, p.y));
  if (cover < 0.005) return;
  const float scale = 1.0 / 2.35;
  vec2 uv = M2 * p.xz * scale;
  vec2 gradX = M2 * dx * scale, gradY = M2 * dy * scale;
  float blend = smoothstep(0.29, 0.71, vnoise(p.xz * 0.23 + 6.0));
  vec3 earth = mix(textureGrad(tWoodland, uv, gradX, gradY).rgb,
                   textureGrad(tWoodland, uv + vec2(0.39, 0.68), gradX, gradY).rgb, blend);
  s.albedo = mix(s.albedo, earth * 0.74, cover * 0.89);
  vec2 grain = textureGrad(tWoodlandNormal, uv, gradX, gradY).xy * 2.0 - 1.0;
  grain = transpose(M2) * grain * 0.53;
  vec3 bump = vec3(grain.x, 0.0, grain.y);
  n = normalize(n + (bump - n * dot(n, bump)) * cover * (1.0 - blend * 0.44));
}

// One wind-driven density field anchors the cloud silhouettes and
// their shadows to the same positions across the valley.
float cloudField(vec2 plane) {
  vec2 q = (plane - uWind.xz * uWindTravel) * 0.00068;
  vec2 bend = vec2(vnoise(q * 0.61 + 2.0), vnoise(q * 0.69 - 6.0)) - 0.5;
  return vnoise(q + bend * 0.88) * 0.80 + vnoise(q * 2.65 + bend * 1.65) * 0.20;
}

vec3 shadeTerrain(vec3 p, vec3 rd, float t, bool full, vec2 groundDx, vec2 groundDy) {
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

  if (full && uWoodlandScan) woodlandDetail(p, t, F, groundDx, groundDy, n, s);
  if (p.y > 10.0 && p.y < 72.0 && F.b > 8.0) {
    float road = laneCoverage(p.xz);
    // Preserve the scan's granular luminance under the compacted soil.
    float groundLuma = dot(s.albedo, vec3(0.2126, 0.7152, 0.0722));
    s.albedo = mix(s.albedo, (0.041 + groundLuma * 0.63) * vec3(1.15, 0.83, 0.59), road * 0.91);
  }

  // Occlusion: large-scale from how far below its blurred neighbourhood the
  // point sits, small-scale from the erosion detail itself.
  float cav = clamp(1.0 - (F.g - F.r) * 0.045, 0.25, 1.15);
  float ao = cav * (0.55 + 0.45 * smoothstep(0.0, 1.0, n.y * 0.5 + 0.55));

  vec3 key = keyDirection();
  vec3 light = keyColor(p.y);
  float ndl = max(dot(n, key), 0.0);
  float sh = ndl > 0.0 && light.r > 0.0008
    ? sunShadow(p + baseNormal * (0.8 + 0.004 * t), key) : 0.0;
  vec2 cloudPlane = p.xz + key.xz * (1600.0 - p.y) / max(0.15, key.y);
  float cloudShade = cloudField(cloudPlane);
  sh *= 1.0 - 0.46 * smoothstep(0.47, 0.74, cloudShade + uAsh * 0.10);
  if (sh > 0.0 && full) {
    sh *= meshSunVisibility(p, baseNormal, t);
  }
  if (!uHasSunShadow && uShadowBlob.w > 0.0) {
    // The wyrm's shadow, projected along the sun onto whatever is below it.
    vec3 d = p - uShadowBlob.xyz;
    float along = dot(d, -key);
    float r = length(d + key * along);
    float soft = uShadowBlob.w * (1.0 + along * 0.012);
    sh *= 1.0 - 0.8 * smoothstep(soft, soft * 0.35, r) * step(0.0, along) * smoothstep(900.0, 200.0, along);
  }
  vec3 direct = light * ndl * sh;
  vec3 amb = skyAmbient(n) * ao * 1.38;
  // Bounce off the ground back up under overhangs — keeps crevices from going dead black.
  amb += skyAmbient(vec3(0.0, 1.0, 0.0)) * 0.10 * clamp(-n.y * 0.5 + 0.5, 0.0, 1.0) * s.albedo;

  float lake = (1.0 - smoothstep(LAKE_RADIUS - 4.0, LAKE_RADIUS + 2.0, length(p.xz - LAKE_CENTER)))
               * (1.0 - smoothstep(-1.0, 2.0, F.b));
  float localGlow = 1.0 - lake * (0.74 - 0.43 * smoothstep(0.10, 0.92, s.emit.r));
  vec3 hot = lavaLight(F.b, p.y, F.r) * (0.35 + 0.65 * ao) * localGlow
           + ventLight(p, n) + fireLight(p, n) + flashLight(p, n);

  vec3 col = s.albedo * (direct + amb + hot) + s.emit;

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
    vec3 h = normalize(key - rd);
    float nh = max(dot(n, h), 0.0), nv = max(dot(n, -rd), 0.001);
    float a2 = pow(max(s.rough, 0.22), 4.0);
    float denom = 1.0 + nh * nh * (a2 - 1.0);
    float distribution = a2 / max(denom * denom, 1e-5);  // GGX D times pi
    float visibility = 0.5 / max(0.001,
      ndl * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * ndl * ndl));
    float halfFresnel = s.spec + (1.0 - s.spec) * pow(1.0 - max(dot(-rd, h), 0.0), 5.0);
    col += light * sh * ndl * distribution * visibility * halfFresnel;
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
  float tw = 0.94 + 0.06 * sin(uTime * (0.42 + m) + m * 40.0);
  return s * (m - 0.86) * 7.0 * tw;
}

vec3 skyColor(vec3 rd, bool withSun) {
  vec3 col = skyLut(rd);
  float mu = dot(rd, uSunDir);
  vec3 sc = sunAt(2500.0);
  if (withSun) {
    float angle = sqrt(max(0.0, 2.0 * (1.0 - mu)));
    float edge = min(uPixelAngle * 0.65, 0.0035);
    float disc = 1.0 - smoothstep(0.00465 - edge, 0.00465 + edge, angle);
    vec3 diskLight = sc / max(1.0, max(sc.r, max(sc.g, sc.b)) * 0.33);
    col += diskLight * disc * 6.0 * smoothstep(-0.012, 0.004, rd.y);
    col += sc * (pow(max(mu, 0.0), 1250.0) * 0.65 + pow(max(mu, 0.0), 98.0) * 0.08);
  }
  // Stars, drowned by any daylight left in that part of the sky.
  float dark = uNight * (1.0 - smoothstep(0.04, 0.14, dot(col, vec3(0.3333))));
  col += vec3(0.75, 0.85, 1.0) * stars(rd) * dark * smoothstep(0.0, 0.18, rd.y)
    * (0.24 * (1.0 - uAsh));
  if (withSun && uMoonCol.r > 0.001) {
    float angle = sqrt(max(0.0, 2.0 * (1.0 - dot(rd, uMoonDir))));
    float width = min(uPixelAngle * 0.78, 0.0034);
    float moonDisc = 1.0 - smoothstep(0.0049 - width, 0.0049 + width, angle);
    col += uMoonCol * (14.0 * moonDisc + 0.6 * exp(-angle * angle * 900.0));
  }

  // High cirrus: one thin sheet, lit from below once the sun is down.
  if (rd.y > 0.012) {
    float tc = (9000.0 - uCamPos.y) / rd.y;
    vec2 cp = (uCamPos.xz + rd.xz * tc - uWind.xz * uWindTravel * 2.3) * 0.000055;
    float c = fbm(cp * vec2(1.0, 2.6)) * 0.62 + fbm(cp * 3.1 + 4.0) * 0.38;
    c = smoothstep(0.50, 0.86, c) * smoothstep(0.012, 0.16, rd.y);
    vec3 lit = sc * (0.24 + 0.92 * pow(max(mu, 0.0), 3.0)) + skyLutBlur(vec3(0.0, 1.0, 0.0), 4.0);
    col = mix(col, lit, c * 0.39);
  }
  // The underside of the lower clouds is in shade. The thin rim catches
  // direct light, with a softer highlight when the camera faces the sun.
  if (rd.y > 0.024 && uCamPos.y < 1599.0) {
    vec2 plane = uCamPos.xz + rd.xz * ((1600.0 - uCamPos.y) / rd.y);
    float density = cloudField(plane);
    vec2 across = (plane - uWind.xz * uWindTravel) * 0.0019;
    float detail = vnoise(across + 17.0 + density * 1.8);
    float cover = density + (detail - 0.5) * 0.14 + uAsh * 0.13;
    float opacity = smoothstep(0.52, 0.79, cover) * smoothstep(0.025, 0.20, rd.y);
    if (opacity > 0.001) {
      float towardSun = cloudField(plane + keyDirection().xz * 260.0);
      // Multiple scattering keeps a thick cloud's core luminous. Darkening
      // by opacity alone cut dark elliptical holes into every dense lobe.
      float rim = clamp((density - towardSun) * 3.3 + 0.24, 0.20, 1.0);
      float silver = pow(max(mu, 0.0), 18.0) * (1.0 - smoothstep(0.55, 0.74, density));
      float core = smoothstep(0.62, 0.86, cover);
      vec3 cloud = skyLutBlur(vec3(0.0, 1.0, 0.0), 4.0) * (0.80 - 0.20 * opacity + 0.10 * core + (detail - 0.5) * 0.16)
                 + (sc * (rim * 0.36 + silver * 0.63) + uMoonCol * rim * 0.63) * (1.0 - uAsh * 0.65);
      col = mix(col, cloud, opacity * (0.72 - 0.14 * uNight));
    }
  }
  return col;
}

/* ── ocean ───────────────────────────────────────────────────────────── */

vec3 waveNormal(vec2 p, float t, float viewElevation) {
  // A wind sea is many trains of slightly different direction, wavelength
  // and phase. A few regular octaves interfere into a repeating moire that
  // reads as concentric rings from altitude, so the spectrum here is
  // scattered: each wave gets its own direction around the wind, a
  // non-harmonic wavelength and a random phase, and the whole field is
  // warped by slow noise so no two crests line up for long.
  float fade = 1.0 / (1.0 + t * t * 0.000004);
  float footprint = t * uPixelAngle / max(viewElevation, 0.075);
  vec2 warp = vec2(vnoise(p * 0.0021 + 3.1), vnoise(p * 0.0021 + 9.7)) * 70.0;
  vec2 q = p + warp;
  vec2 g = vec2(0.0);
  float wind = 0.6435;                                // atan of (0.6, 0.8)
  float f = 0.045, a = 0.80;
  for (int i = 0; i < 11; i++) {
    float fi = float(i);
    // Waves shorter than about four pixels are averaged out rather than
    // sampled: below that they alias into blocky, crawling glitter.
    if (footprint * f >= 1.3) break;
    float h1 = hash12(vec2(fi, 3.7)), h2 = hash12(vec2(fi, 8.1));
    float ang = wind + (h1 - 0.5) * 2.1;
    vec2 d = vec2(cos(ang), sin(ang));
    float ph = dot(q, d) * f - uTime * sqrt(f * 9.8) + h2 * 6.2831;
    float fundamental = 1.0 - smoothstep(0.30, 1.3, footprint * f);
    float crest = 1.0 - smoothstep(0.30, 1.3, footprint * f * 2.0);
    // Sharpened crests, broad troughs (first Stokes harmonic).
    g += d * (fundamental * cos(ph) + crest * 0.24 * cos(2.0 * ph + 0.4)) * a * f;
    f *= 1.31 + 0.18 * h2;
    a *= 0.80;
  }
  float ripple = 1.0 - smoothstep(0.25, 0.9, footprint * 0.9);
  if (ripple > 0.0) {
    vec3 nd = noised(M2 * p * 0.9 + uTime * vec2(0.4, 0.3));
    g += nd.yz * (0.07 * fade * ripple);
    float fine = 1.0 - smoothstep(0.25, 0.9, footprint * 2.7);
    if (fine > 0.0) {
      vec3 nd2 = noised(M2 * M2 * p * 2.7 - uTime * vec2(0.5, 0.2));
      g += nd2.yz * (0.03 * fade * fine);
    }
  }
  // Wind gusts roughen some patches of the sea more than others.
  float gust = 0.65 + 0.7 * vnoise(p * 0.0035 - uTime * vec2(0.012, 0.008));
  g *= mix(0.32, 1.0, fade) * gust * 0.72;
  return normalize(vec3(-g.x, 1.0, -g.y));
}

vec3 shadeOcean(vec3 p, vec3 rd, float t) {
  vec4 F = fieldAt(p.xz);
  float depth = SEA - F.r;                                     // metres of water
  vec3 n = waveNormal(p.xz, t, -rd.y);
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), smoothstep(1.5, 0.0, depth) * 0.7));

  float ndv = max(dot(n, -rd), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 r = reflect(rd, n);
  r.y = abs(r.y) + 0.01;
  r = normalize(r);
  // Land is found along a calmer normal: reflections of a whole hillside
  // are stretched and rippled on real water, not shattered pixel by pixel.
  // The land is traced as a mirror image whose ray start is displaced by
  // the waves, so the island's reflection wobbles as a whole instead of
  // breaking into hard-edged hit/miss speckle.
  vec3 rl = normalize(vec3(rd.x, abs(rd.y) + 0.01, rd.z));
  vec3 ro2 = p + vec3(n.x * 55.0, 0.3, n.z * 55.0);

  float horizon = smoothstep(3800.0, 17500.0, t);
  // At grazing distance the crests average into the haze over open water.
  // Reflection: sky, then whatever land the reflected ray actually reaches.
  // The sky is mirrored along a calmer normal and part-blurred: thresholded
  // cloud edges seen through every ripple turned into hard contour squiggles.
  vec3 rs = reflect(rd, normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.55)));
  rs = normalize(vec3(rs.x, abs(rs.y) + 0.01, rs.z));
  vec3 refl = mix(skyColor(rs, false), skyLutBlur(r, 2.0), 0.35);
  float rt0, rt1;
  if (uQuality > 0.4 && landRange(ro2, rl, rt0, rt1)) {
    bool rh;
    float rt = march(ro2, rl, max(rt0, 1.0), min(rt1, 2600.0), rh);
    if (rh) {
      vec3 q = ro2 + rl * rt;
      vec4 QF = fieldAt(q.xz);
      // A lit, mid-toned approximation of the slope that is reflected; a
      // near-black stand-in drew a dark halo round the whole island.
      float green = smoothstep(240.0, 90.0, q.y) * smoothstep(60.0, 190.0, QF.b);
      vec3 alb = mix(vec3(0.075, 0.066, 0.058), vec3(0.060, 0.072, 0.036), green);
      vec3 land = alb * (skyAmbient(vec3(0.0, 1.0, 0.0)) * 1.1
                         + keyColor(0.0) * max(keyDirection().y, 0.0) * 0.55)
                + lavaLight(QF.b, q.y, QF.r) * 0.05
                + (QF.b < 1.0 ? blackbody(0.75) * uLavaPower * 2.4 : vec3(0.0));
      refl = mix(refl, applyFog(land, p, rl, rt), 0.92);
    }
  }
  // Sun glitter.
  float nh = max(dot(n, normalize(keyDirection() - rd)), 0.0);
  float glitter = 1.0 - smoothstep(1300.0, 7000.0, t);
  refl += keyColor(0.0) * (pow(nh, 360.0) * (uNight > 0.5 ? 8.0 : 15.0) * glitter + pow(nh, 44.0) * 0.51);
  // The vent and the lava glow reach across the water as a broken column of light.
  vec3 toV = normalize(uVent + vec3(0.0, 120.0, 0.0) - p);
  float vg = pow(max(dot(r, toV), 0.0), 26.0);
  refl += vec3(1.0, 0.34, 0.08) * vg * uLavaPower * (0.35 + 2.4 * uErupt);
  vec3 toF = normalize(uFlash.xyz - p);
  refl += vec3(0.7, 0.8, 1.0) * pow(max(dot(r, toF), 0.0), 12.0) * uFlash.w * 1.5;

  // Water body: black sand showing through the shallows, absorbing to deep teal.
  vec3 amb = skyAmbient(vec3(0.0, 1.0, 0.0));
  vec3 deep = vec3(0.010, 0.030, 0.040) * amb * 3.0;
  vec3 bed = vec3(0.030, 0.030, 0.032) * (amb + keyColor(0.0) * max(keyDirection().y, 0.0));
  vec3 absorb = exp(-max(depth, 0.0) * vec3(0.55, 0.20, 0.14));
  vec3 body = mix(deep, bed, absorb);
  body += lavaLight(F.b, SEA, SEA) * 0.03;

  vec3 col = mix(body, refl, fres);

  // Shoaling waves break in irregular sets. The shallow run-up hugs
  // the beach while the outer crests form broken, moving lace.
  if (depth < 11.0) {
    // Surf: a swash line that is broken into lace and gaps, never a solid
    // white outline, and that softens to a grey haze where a pixel spans
    // more than the foam's detail.
    vec2 uv = p.xz;
    float footprint = t * uPixelAngle / max(-rd.y, 0.06);
    float advect = uTime * 0.74;
    float irregular = vnoise(uv * 0.032 - vec2(advect * 0.04, 0.0));
    float set = sin(depth * 1.05 + uTime * 1.5 + irregular * 5.2) * 0.5 + 0.5;
    float crossed = sin(depth * 2.1 + uTime * 2.2 + irregular * 6.2 + uv.x * 0.057) * 0.5 + 0.5;
    float lace = vnoise(M2 * (uv + vec2(advect * 0.45, advect)) * 0.27
                        + vnoise(uv * 0.063) * 2.4);
    float lace2 = vnoise(M2 * uv * 0.85 + vec2(0.0, uTime * 0.6) + lace * 1.7);
    float detail = smoothstep(2.5, 0.4, footprint);
    lace = mix(0.5, lace * 0.65 + lace2 * 0.35, detail);
    float shoal = 1.0 - smoothstep(3.0, 9.0, depth);
    float swash = (1.0 - smoothstep(0.25, 1.6, depth)) * smoothstep(0.22, 0.62, lace + (set - 0.5) * 0.5);
    float crest = smoothstep(0.62, 0.93, set) * smoothstep(0.30, 0.72, lace) * shoal;
    float wash = swash * (0.45 + crossed * 0.30) + crest * (0.30 + crossed * 0.35);
    wash *= smoothstep(-0.03, 0.30, depth) * (1.0 - smoothstep(4500.0, 8500.0, t));
    // Sub-pixel foam averages down instead of flickering into a white rim.
    wash *= mix(0.55, 1.0, detail);
    vec3 foam = vec3(0.50, 0.53, 0.56) * (amb * 1.34 + keyColor(0.0) * max(keyDirection().y, 0.0));
    // Churned sand turns the shallows milky just behind the break.
    col = mix(col, foam * 0.42, (1.0 - smoothstep(0.3, 4.0, depth)) * 0.25);
    col = mix(col, foam, clamp(wash, 0.0, 0.75));
  }
  vec3 horizonSky = skyLutBlur(normalize(vec3(rd.x, 0.003, rd.z)), 2.0);
  col = mix(col, horizonSky * 0.87 + skyAmbient(vec3(0.0, 1.0, 0.0)) * 0.10, horizon);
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

  vec2 samplePos = ro.xz + rd.xz * min(hit ? t : tSea, 130.0);
  // Evaluate derivatives before the sky/ground split. The GPU can filter
  // the longer pixel axis without erasing detail across the shorter one.
  vec2 groundDx = dFdx(samplePos), groundDy = dFdy(samplePos);
  vec3 col;
  float dist;
  if (hit && t < tSea) {
    vec3 p = ro + rd * t;
    col = shadeTerrain(p, rd, t, true, groundDx, groundDy);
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
  gl_FragColor = vec4(col, 1.0);
}
`;
