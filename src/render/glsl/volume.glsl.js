/**
 * The media pass: eruption column, drifting ash umbrella, ground haze, lava
 * fume and the dragon's fire, marched as participating media.
 *
 * Output is premultiplied in-scattered radiance in rgb and transmittance in
 * alpha; the composite pass does  scene * a + rgb.
 *
 * The column is what sells the frame, so it gets real treatment: a density
 * field with buoyant cauliflower billows, light marched towards the sun so the
 * lit side is lit and the far side is not, incandescence at the throat that
 * fades with height, and lightning that illuminates it from inside.
 */
import { COMMON, RAY_SETUP } from './common.glsl.js';

export const VOLUME_FRAG = /* glsl */`
${COMMON}
${RAY_SETUP}
in vec2 vUv;

uniform highp sampler2D tDepth;
uniform mat4  uProj;
uniform vec3  uCamFwd;
uniform vec4  uPlume;     // x density, y column height, z shock radius, w shock strength
uniform float uHaze;
uniform float uPlumeTravel;
uniform float uVolSteps;

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

/* ── the column ──────────────────────────────────────────────────────── */

/** Column axis at a height: leans downwind as it climbs. */
vec2 axisAt(float y) {
  float k = max(y - uVent.y, 0.0);
  vec2 crosswind = vec2(-uWind.z, uWind.x);
  float eddy = sin(k * 0.007 - uTime * 0.09) * min(k * 0.16, 52.0);
  return uVent.xz + uWind.xz * (k * 0.10 + k * k * 0.00019) + crosswind * eddy;
}

float plumeRadius(float k, float H) {
  // Narrow throat, widening with entrainment, then the umbrella.
  float r = 36.0 + k * 0.21;
  float cap = smoothstep(0.62, 1.0, k / H);
  return r + cap * cap * H * 0.55;
}

/** Density and "heat" (x, y) of the column at p. */
vec2 plume(vec3 p, bool cheap) {
  float H = uPlume.y;
  float k = p.y - uVent.y;
  if (k < -30.0 || k > H * 1.12) return vec2(0.0);
  vec2 ax = axisAt(p.y);
  float r = length(p.xz - ax);
  float R = plumeRadius(max(k, 0.0), H);
  if (r > R * 1.7) return vec2(0.0);

  // Billows rise with the gas: scroll the noise upward.
  vec3 q = vec3(p.x - ax.x, k - uPlumeTravel, p.z - ax.y);
  // Billow size grows with the column, in two fixed bands blended by height so
  // the pattern never shears.
  float band = smoothstep(150.0, 700.0, k);
  float b1 = textureLod(tNoise3, q * (1.0 / 260.0), 0.0).g;
  float b2 = textureLod(tNoise3, q * (1.0 / 620.0) + 0.37, 0.0).g;
  float bill = mix(b1, b2, band);
  float pulse = 0.88 + 0.19 * sin(k * 0.024 - uPlumeTravel * 0.022);
  float shape = pulse - r / R + (bill - 0.46) * 1.65;
  if (!cheap) {
    vec4 n2 = textureLod(tNoise3, q * (1.0 / 95.0) + vec3(0.37, 0.0, 0.11), 0.0);
    shape -= (1.0 - n2.b) * 0.34;                     // erode the edges
    shape += (n2.a - 0.5) * 0.10;
  }
  float d = smoothstep(0.0, 0.16, shape);
  // Fade in above the throat, out at the top of the umbrella.
  d *= smoothstep(-20.0, 30.0, k) * smoothstep(H * 1.1, H * 0.86, k);
  // Thinner when merely fuming; a dense wall in eruption.
  d *= uPlume.x * (0.55 + 0.45 * smoothstep(0.0, 200.0, k) + 0.9 * uErupt);
  // The plume grows opaque after it rises. At the rim, the hot outflow
  // still reads through the thinner ash before it spills down the flank.
  d *= mix(0.44, 1.0, smoothstep(5.0, 104.0, k));
  float heat = exp(-max(k, 0.0) / (34.0 + 62.0 * uErupt)) * (0.3 + 0.7 * uErupt)
             * smoothstep(1.1, 0.2, r / R);
  return vec2(d * 0.045, heat);
}

/** Conservative distance from p to the column's envelope. */
float plumeDist(vec3 p) {
  float H = uPlume.y;
  float k = p.y - uVent.y;
  float kc = clamp(k, 0.0, H * 1.12);
  vec2 ax = axisAt(uVent.y + kc);
  float r = length(p.xz - ax) - plumeRadius(kc, H) * 1.35;
  float v = max(-30.0 - k, k - H * 1.12);
  return max(r, v);
}

/** Thin ash/steam hugging the ground and pooling in low terrain. */
float haze(vec3 p) {
  if (p.y > 520.0) return 0.0;
  float h = fieldAt(p.xz).g;
  float above = p.y - max(h, SEA);
  if (above < 0.0) return 0.0;
  float n = textureLod(tNoise3, p * vec3(0.0011, 0.0030, 0.0011) + vec3(uTime * 0.004, 0.0, uTime * 0.003), 0.0).r;
  float d = exp(-above / 46.0) * smoothstep(0.34, 0.80, n);
  return d * 0.0009 * uHaze;
}

/** Fume rising off open melt. x density, y heat. */
vec2 fume(vec3 p) {
  if (p.y > 300.0) return vec2(0.0);
  vec4 F = fieldAt(p.xz);
  if (F.b > 60.0) return vec2(0.0);
  float above = p.y - F.r;
  if (above < 0.0 || above > 150.0) return vec2(0.0);
  float n = textureLod(tNoise3, vec3(p.x, above - uTime * 7.0, p.z) * 0.006, 0.0).r;
  float near = smoothstep(60.0, -6.0, F.b);
  float d = near * exp(-above / 34.0) * smoothstep(0.38, 0.8, n);
  return vec2(d * 0.0042, near * exp(-above / 18.0));
}

/** The dragon's breath: a turbulent cone. x density, y temperature. */
vec2 fire(vec3 p) {
  if (uFire.w < 0.002) return vec2(0.0);
  vec3 d = p - uFire.xyz;
  float a = dot(d, uFireDir);
  if (a < -2.0 || a > uFireLen) return vec2(0.0);
  float u = clamp(a / max(uFireLen, 0.01), 0.0, 1.0);
  float rad = 2.5 + a * 0.16;
  vec3 offset = d - uFireDir * a;
  float outer = length(offset) / rad;
  if (outer > 1.6) return vec2(0.0);
  // Buoyancy bends the cooling tail of the jet; turbulence travels with
  // the mouth and rolls outward where the hot exhaust entrains cold air.
  vec3 rise = vec3(0.0, 1.0, 0.0) - uFireDir * uFireDir.y;
  float radius = length(offset - rise * (rad * u * u * 0.38)) / rad;
  vec3 s = d * 0.016 - uFireDir * uTime * 0.8;
  vec4 n = textureLod(tNoise3, s, 0.0);
  float shape = 1.0 - radius + (n.g - 0.54) * 1.45 + (n.a - 0.5) * 0.38;
  float den = smoothstep(-0.05, 0.42, shape) * (1.0 - smoothstep(0.75, 1.0, u))
            * smoothstep(-0.02, 0.035, u);
  float core = (1.0 - smoothstep(0.12, 0.92, radius)) * (1.0 - u * 0.67);
  float T = clamp(0.05 + core * 0.83 + (n.r - 0.40) * 0.77 + (n.b - 0.5) * 0.4, 0.0, 1.05);
  return vec2(den * 0.105 * uFire.w, T);
}

// Clip to a cylinder enclosing the full turbulent jet. Distant fire can be
// narrower than a single atmosphere step, so land a sample at its entrance
// and use smaller intervals only while the ray is near the flame.
bool fireRange(vec3 ro, vec3 rd, float limit, out float lo, out float hi) {
  lo = 0.0; hi = limit;
  if (uFire.w < 0.002) return false;
  vec3 rel = ro - uFire.xyz;
  float along = dot(rel, uFireDir), rate = dot(rd, uFireDir);
  if (abs(rate) > 1e-5) {
    float a = (-2.0 - along) / rate, b = (uFireLen - along) / rate;
    lo = max(lo, min(a, b)); hi = min(hi, max(a, b));
  } else if (along < -2.0 || along > uFireLen) return false;
  vec3 origin = rel - along * uFireDir, dir = rd - rate * uFireDir;
  float a = dot(dir, dir), b = dot(origin, dir);
  float radius = (2.5 + 0.16 * uFireLen) * 1.6;
  float c = dot(origin, origin) - radius * radius;
  if (a > 1e-7) {
    float disc = b * b - a * c;
    if (disc < 0.0) return false;
    float root = sqrt(disc);
    lo = max(lo, (-b - root) / a); hi = min(hi, (-b + root) / a);
  } else if (c > 0.0) return false;
  return hi > lo;
}

/* ── lighting ────────────────────────────────────────────────────────── */

float hg(float mu, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
}

/** Optical depth from p towards the sun, through the column only. */
float sunDepth(vec3 p) {
  float od = 0.0, st = 46.0;
  vec3 q = p;
  for (int i = 0; i < 5; i++) {
    q += uSunDir * st;
    od += plume(q, i > 1).x * st;
    st *= 1.55;
  }
  return od;
}

void main() {
  vec3 ro = uCamPos;
  vec3 rd = rayDir(vUv);

  float depth = textureLod(tDepth, vUv, 0.0).r;
  float tMax = 9000.0;
  if (depth < 0.99999) {
    float ndc = depth * 2.0 - 1.0;
    float zv = uProj[3][2] / (ndc + uProj[2][2]);
    tMax = min(tMax, zv / max(dot(rd, uCamFwd), 1e-3));
  }
  // Nothing interesting above the umbrella.
  float top = uVent.y + uPlume.y * 1.15;
  if (rd.y > 1e-4 && ro.y < top) tMax = min(tMax, (top - ro.y) / rd.y);
  if (ro.y > top && rd.y >= 0.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }

  int N = int(uVolSteps);
  // There is no temporal accumulator. Keep one stratification per pixel so
  // a still camera never changes the optical path through a stationary plume.
  float jitter = 0.38 + 0.24 * ign(gl_FragCoord.xy);
  float mu = dot(rd, uSunDir);
  float phase = mix(hg(mu, 0.55), hg(mu, -0.18), 0.35) * 4.0 * PI;
  vec3 skyAmb = skyLutBlur(vec3(0.0, 1.0, 0.0), 5.0) * 0.55 + skyLutBlur(normalize(vec3(rd.x, 0.15, rd.z)), 4.0) * 0.45;

  vec3 L = vec3(0.0);
  float T = 1.0;
  float t = 0.0;
  // Step grows with distance: fine near the lens, coarse at the horizon.
  float st0 = 4.0;
  float grow = pow(max(tMax, 60.0) / st0, 1.0 / float(N));
  grow = clamp(grow, 1.02, 1.18);
  float st = st0;
  float fireStart, fireEnd;
  bool throughFire = fireRange(ro, rd, tMax, fireStart, fireEnd);
  int budget = N + (throughFire ? 26 : 0);

  for (int i = 0; i < 122; i++) {
    if (i >= budget || t >= tMax || T < 0.012) break;
    vec3 begin = ro + rd * t;
    float pd = plumeDist(begin);
    float fine = clamp(plumeRadius(clamp(begin.y - uVent.y, 0.0, uPlume.y), uPlume.y) * 0.22, 9.0, 70.0);
    float stp = min(tMax - t, min(st, max(pd * 0.7, fine)));
    if (throughFire && t < fireEnd) {
      if (t < fireStart - 0.001) stp = min(stp, fireStart - t);
      else stp = min(stp, clamp(dot(begin - uFire.xyz, uFireDir) * 0.045 + 1.4, 1.4, 8.0));
    }
    vec3 p = begin + rd * (stp * jitter);
    vec2 pl = plume(p, false);
    float hz = haze(p);
    vec2 fu = fume(p);
    vec2 fi = fire(p);
    float sigma = pl.x + hz + fu.x + fi.x;

    if (sigma > 1e-6) {
      // ── scattering ──
      vec3 sun = sunAt(p.y);
      float od = pl.x > 0.00008 || plumeDist(p) < 260.0 ? sunDepth(p) : 0.0;
      // Beer + powder: dark crevices, bright silver edges.
      float beer = exp(-od * 0.9);
      float powder = 1.0 - exp(-od * 2.2 - 0.25);
      vec3 direct = sun * beer * mix(1.0, powder * 1.6, 0.5) * phase;
      vec3 amb = skyAmb * (0.45 + 0.55 * exp(-od * 0.35));

      // Ash is dark; steam and haze are pale.
      vec3 albAsh = vec3(0.33, 0.31, 0.30);
      vec3 albHaze = vec3(0.80, 0.78, 0.76);
      float wAsh = (pl.x + fu.x * 0.5) / sigma;
      vec3 alb = mix(albHaze, albAsh, clamp(wAsh, 0.0, 1.0));

      // Lit from below by the vent and the flows.
      vec3 toV = uVent - p;
      float rv2 = dot(toV, toV);
      vec3 glow = vec3(1.0, 0.30, 0.06) * uLavaPower * (0.35 + 1.5 * uErupt) * 30000.0 / (rv2 + 24000.0);
      glow *= exp(-max(p.y - uVent.y, 0.0) / (150.0 + 260.0 * uErupt)) * exp(-od * 0.5);
      vec4 F = fieldAt(p.xz);
      glow += vec3(1.0, 0.30, 0.06) * uLavaPower * exp(-max(F.b, 0.0) / 45.0) * exp(-max(p.y - F.r, 0.0) / 60.0) * 0.35;

      // Lightning inside the column.
      vec3 toF = uFlash.xyz - p;
      vec3 flash = vec3(0.70, 0.80, 1.0) * uFlash.w * 160000.0 / (dot(toF, toF) + 30000.0);

      // The dragon's fire lights the smoke around it.
      vec3 toD = uFire.xyz + uFireDir * uFireLen * 0.4 - p;
      vec3 fl = vec3(1.0, 0.45, 0.12) * uFire.w * 2600.0 / (dot(toD, toD) + 700.0);

      vec3 S = alb * (direct + amb + glow + flash + fl);

      // ── emission ──
      vec3 E = blackbody(pl.y * 0.85) * pl.x * 10.0 * uLavaPower;
      E += blackbody(fu.y * 0.5) * fu.x * 1.2 * uLavaPower;
      E += blackbody(0.10 + fi.y * 1.07) * fi.x * 9.5;

      float a = exp(-sigma * stp);
      L += T * (S * sigma + E) * (1.0 - a) / sigma;
      T *= a;
    }
    st *= grow;
    t += stp;
  }

  // Pressure front from the blast: a thin bright shell of condensed vapour.
  if (uPlume.w > 0.002) {
    vec3 oc = ro - uVent;
    float b = dot(oc, rd), c = dot(oc, oc) - uPlume.z * uPlume.z;
    float h = b * b - c;
    if (h > 0.0) {
      float th = -b + sqrt(h);
      if (th > 0.0 && th < tMax) {
        float rim = pow(1.0 - clamp(sqrt(h) / uPlume.z, 0.0, 1.0), 5.0);
        vec3 hp = ro + rd * th;
        float up = smoothstep(-0.05, 0.25, normalize(hp - uVent).y);
        L += T * (skyAmb + sunAt(hp.y)) * rim * uPlume.w * 0.5 * up;
      }
    }
  }

  gl_FragColor = vec4(L, T);
}
`;
