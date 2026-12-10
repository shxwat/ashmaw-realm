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
import { WORLD } from '../../world/Heightfield.js';

export const VOLUME_FRAG = /* glsl */`
${COMMON}
${RAY_SETUP}
in vec2 vUv;

uniform highp sampler2D tDepth;
uniform mat4  uProj;
uniform vec3  uCamFwd;
uniform vec4  uBlast;    // age, hot jet, flank current radius, current density
uniform vec4  uPlume;     // x density, y column height, z shock radius, w shock strength
uniform float uHaze;
uniform float uPlumeTravel;
uniform float uVolSteps;
uniform float uFireCut;
const vec2 LAKE_CENTER = vec2(${WORLD.lavaLake.x}.0, ${WORLD.lavaLake.z}.0);
const float LAKE_RADIUS = ${(WORLD.lavaLake.radius * 0.86).toFixed(3)};

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

/* ── the column ──────────────────────────────────────────────────────── */

/** Column axis at a height: leans downwind as it climbs. */
vec2 axisAt(float y) {
  float k = max(y - uVent.y, 0.0);
  vec2 crosswind = vec2(-uWind.z, uWind.x);
  float eddy = sin(k * 0.007 - uPlumeTravel * 0.0047) * min(k * 0.16, 57.0);
  vec2 throat = vec2(12.0, 30.0) * (1.0 - smoothstep(0.0, 188.0, k));
  return uVent.xz + throat + uWind.xz * (k * 0.10 + k * k * 0.00019) + crosswind * eddy;
}

float ashArrival(float k) {
  if (uBlast.x < 0.0) return 0.0;
  float ascent = 36.0 + uBlast.x * 163.0 + min(uBlast.x, 1.1) * 65.0;
  return 1.0 - smoothstep(ascent - 74.0, ascent + 145.0, k);
}

/**
 * The opening blast: a dense, dark bulb of gas and ash that bursts out of the
 * crater, swells to several crater widths in a few seconds and decelerates as
 * it rises, before the sustained column takes over beneath it. Returned as
 * (height of its centre above the vent, radius); radius 0 when absent.
 */
vec2 blastBulb() {
  float a = uBlast.x;
  if (a < 0.0 || a > 14.0) return vec2(0.0);
  float rise = 25.0 + 330.0 * (1.0 - exp(-a * 0.22));
  float swell = 40.0 + 190.0 * (1.0 - exp(-a * 0.75));
  return vec2(rise, swell * (1.0 - smoothstep(6.0, 14.0, a)));
}

float plumeRadius(float k, float H) {
  float strength = smoothstep(0.16, 0.9, uErupt) * ashArrival(k);
  // A convective column entrains air and widens steadily with height, far
  // more than a chimney plume does.
  float jet = 28.0 + k * mix(0.155, 0.30, strength) + strength * 42.0 * smoothstep(26.0, 240.0, k);
  float z = k / H;
  float cap = smoothstep(0.54, 0.87, z) * (1.0 - smoothstep(0.93, 1.12, z));
  float R = jet + cap * H * mix(0.065, 0.46, strength);
  vec2 bulb = blastBulb();
  if (bulb.y > 0.0) {
    float t = (k - bulb.x) / max(bulb.y, 1.0);
    // Round on top, pinched into the column below.
    // Round on top; the underside narrows smoothly into the column.
    float body = sqrt(max(0.0, 1.0 - t * t)) * mix(0.6, 1.0, smoothstep(-1.0, 0.1, t));
    R = max(R, bulb.y * body);
  }
  return R;
}

/** Density and temperature of rising ash. */
vec2 plume(vec3 p, bool cheap) {
  float H = uPlume.y;
  float k = p.y - uVent.y;
  if (k < -27.0 || k > H * 1.12) return vec2(0.0);
  vec2 ax = axisAt(p.y);
  float r = length(p.xz - ax);
  float R = plumeRadius(max(k, 0.0), H);
  if (r > R * 1.64) return vec2(0.0);

  float heightBand = smoothstep(125.0, 790.0, k);
  vec3 q = vec3(p.x - ax.x, k - uPlumeTravel, p.z - ax.y);
  vec4 head = textureLod(tNoise3, q * (1.0 / 560.0) + 0.36, 0.0);
  vec3 billow = q + (head.rgb - 0.5) * mix(38.0, 190.0, heightBand);
  float lobes = textureLod(tNoise3, billow * (1.0 / 275.0), 0.0).g;
  float wave = textureLod(tNoise3, vec3(0.31, q.y * 0.0038, 0.18), 0.0).a;
  float shape = mix(0.66, 1.06, wave) - r / R + (mix(lobes, head.g, heightBand * 0.55) - 0.48) * 1.67;
  if (!cheap) {
    vec4 edges = textureLod(tNoise3, billow * mix(1.0 / 45.0, 1.0 / 92.0, heightBand) + vec3(0.37, 0.0, 0.11), 0.0);
    shape += (edges.b - 0.55) * 0.47 + (edges.a - 0.5) * 0.21;
  }
  float d = smoothstep(-0.04, 0.29, shape);
  float neck = (1.0 - smoothstep(0.30, 0.94, r / R)) * (1.0 - smoothstep(55.0, 116.0, k));
  d = max(d, neck * (0.44 + 0.53 * lobes));
  d *= smoothstep(-26.0, 4.0, k) * (1.0 - smoothstep(H * 0.82, H * 1.12, k));
  float youngAsh = ashArrival(k);
  vec2 bulb = blastBulb();
  if (bulb.y > 0.0) youngAsh = max(youngAsh, 1.0 - smoothstep(bulb.x + bulb.y * 0.6, bulb.x + bulb.y * 1.2, k));
  float steam = (1.0 - smoothstep(530.0, 770.0, k)) * 0.27;
  d *= mix(steam, uPlume.x * (0.85 + 0.55 * uErupt), youngAsh);
  // Hot gas is visible between the ejecta before the rising ash thickens.
  d *= mix(0.63, 1.0, smoothstep(7.0, 104.0, k));
  float centerHeat = (1.0 - smoothstep(0.10, 0.83, r / R));
  // Each pulse throws an incandescent fountain a couple of hundred metres
  // up the column's core before the ash closes over it.
  float heat = exp(-max(k, 0.0) / (27.0 + uBlast.y * 150.0)) * (0.22 + 0.35 * uErupt + 0.80 * uBlast.y);
  // Gas does not glow; only the spatter carried in it does. Before the blast
  // (and at rest) the steam over the throat holds very little of it.
  heat *= uBlast.x < 0.0 ? mix(0.30, 1.0, uNight) : mix(0.18, 1.0, youngAsh);
  return vec2(d * 0.034, heat * centerHeat);
}

/** Conservative distance from p to the column's envelope. */
float plumeDist(vec3 p) {
  float H = uPlume.y;
  float k = p.y - uVent.y;
  float kc = clamp(k, 0.0, H * 1.12);
  vec2 ax = axisAt(uVent.y + kc);
  float r = length(p.xz - ax) - plumeRadius(kc, H) * 1.60;
  return max(r, max(-27.0 - k, k - H * 1.12));
}

/** Dense collapse clouds follow the flanks beneath the higher ash. */
float ashCurrent(vec3 p, vec4 ground) {
  if (uBlast.w < 0.003 || p.y > uVent.y + 74.0) return 0.0;
  vec2 fromVent = p.xz - uVent.xz;
  float r = length(fromVent);
  float front = 58.0 + uBlast.z;
  if (r < 55.0 || r > front + 98.0) return 0.0;
  float above = p.y - max(ground.r, SEA);
  if (above < 0.0 || above > 192.0) return 0.0;
  vec2 dir = fromVent / r;
  // Flank gullies steer the two lobes away from the central spillway.
  float western = dot(dir, vec2(-0.52, 0.854));
  float eastern = dot(dir, vec2(0.87, 0.493));
  float spread = max(smoothstep(0.60, 0.96, western), smoothstep(0.67, 0.99, eastern) * 0.89);
  spread *= mix(0.14, 1.0, smoothstep(18.0, 85.0, abs(fromVent.x - r * 0.29)));
  if (spread < 0.01) return 0.0;

  float deck = mix(105.0, 56.0, smoothstep(170.0, 690.0, r));
  vec3 q = vec3(p.xz - dir * uBlast.z * 0.71, above - uBlast.x * 3.8);
  vec4 roll = textureLod(tNoise3, q.xzy * vec3(0.0095, 0.014, 0.0095), 0.0);
  float brokenFront = front + (roll.g - 0.52) * 126.0;
  float head = 1.0 - smoothstep(brokenFront - 38.0, brokenFront + 52.0, r);
  float trail = exp(-max(front - r, 0.0) / 270.0) * smoothstep(55.0, 108.0, r);
  float curl = smoothstep(0.28, 0.78, roll.g + (roll.a - 0.5) * 0.42);
  float column = 1.0 - smoothstep(deck * 0.17, deck * (0.80 + curl * 1.10), above);
  return uBlast.w * spread * head * trail * column * (0.004 + 0.030 * curl);
}

/** Thin ash/steam hugging the ground and pooling in low terrain. */
float haze(vec3 p, float h) {
  if (p.y > 520.0) return 0.0;
  float above = p.y - max(h, SEA);
  if (above < 0.0) return 0.0;
  vec2 windward = p.xz - uWind.xz * uWindTravel * 0.55;
  vec4 banks = textureLod(tNoise3, vec3(windward.x * 0.00165, p.y * 0.0044, windward.y * 0.00165), 0.0);
  float clearHaze = exp(-above / 38.0) * smoothstep(0.33, 0.76, banks.r);
  float suspended = exp(-above / 105.0) * (0.25 + 0.75 * smoothstep(0.30, 0.78, 0.7 * banks.r + 0.3 * banks.g));
  return mix(clearHaze, suspended, uAsh) * 0.00092 * uHaze;
}

/** Fume rising off open melt. x density, y heat. */
vec2 fume(vec3 p, vec4 ground) {
  if (p.y > 435.0) return vec2(0.0);
  float above = p.y - ground.r;
  if (ground.b > 32.0 || above < 0.0 || above > 91.0) return vec2(0.0);

  vec2 upwind = p.xz - uWind.xz * above * (0.22 + 0.052 * uWind.y);
  float sourceBank = fieldAt(upwind).b;
  float source = 1.0 - smoothstep(-3.0, 10.0 + above * 0.11, sourceBank);
  vec2 basin = upwind - LAKE_CENTER;
  float basinRadius = length(basin);
  float inLake = 1.0 - smoothstep(LAKE_RADIUS - 4.0, LAKE_RADIUS + 8.0, basinRadius);
  float inlet = smoothstep(33.0, 76.0, -basin.y) * (1.0 - smoothstep(8.0, 31.0, abs(basin.x - basin.y * 0.34)));
  float shoreline = smoothstep(LAKE_RADIUS * 0.74, LAKE_RADIUS, basinRadius) * 0.30;
  source *= mix(1.0, 0.055 + max(inlet * 0.88, shoreline), inLake);
  float mouth = exp(-length((p.xz - uVent.xz - vec2(14.0, 36.0)) * vec2(1.2, 0.69)) / 66.0);
  float detached = smoothstep(0.05, 4.1, above) * (1.0 - smoothstep(49.0, 91.0, above));
  vec3 cell = vec3(upwind.x * 0.029, (above - uTime * 5.3 - uPlumeTravel * mouth * 0.15) * 0.038, upwind.y * 0.026);
  vec4 wisps = textureLod(tNoise3, cell, 0.0);
  float ribbon = smoothstep(0.33 + 0.10 * inLake, 0.78, 0.53 * wisps.g + 0.27 * wisps.a + 0.20 * wisps.r);
  float density = source * detached * ribbon * exp(-above / 27.0);
  return vec2(density * (0.0024 + 0.0011 * uErupt + mouth * 0.0068), source * exp(-above / 11.0));
}

float fireRadius(float distance) {
  return 1.65 + distance * mix(0.055, 0.109, smoothstep(9.0, 103.0, distance));
}

vec3 fireLift() {
  vec3 rise = vec3(uWind.x * 0.24, 1.0, uWind.z * 0.24);
  return rise - uFireDir * dot(rise, uFireDir);
}

vec3 fireRise(float distance, vec3 rise) {
  return rise * (0.00073 * distance * distance);
}

/** A dense jet breaks into hot, entraining folds surrounded by cooler soot. */
vec3 fire(vec3 p, vec3 rise) {
  vec3 d = p - uFire.xyz;
  float along = dot(d, uFireDir);
  if (along < -0.9 || along > uFireLen) return vec3(0.0);
  float down = max(0.0, along);
  float radius = fireRadius(down);
  float age = down / 165.0;
  vec3 offset = d - uFireDir * along - fireRise(down, rise);
  float radial = length(offset) / radius;
  if (radial > 1.94) return vec3(0.0);

  // Carry large folds downstream. Fine folds stretch under shear near the
  // edge, while the center stays bright and coherent as it leaves the jaws.
  float mixAir = smoothstep(4.0, 53.0, down);
  vec3 q = offset * (0.27 * inversesqrt(radius)) + uFireDir * (down * 0.017 - uTime * 2.85);
  vec4 eddy = textureLod(tNoise3, q + vec3(0.21, 0.45, 0.63), 0.0);
  vec3 shear = (eddy.arb - 0.5) * mixAir;
  vec3 displaced = offset / radius + shear * 1.70;
  vec4 folds = textureLod(tNoise3, q * 1.77 + shear * 0.42, 0.0);
  float surface = length(displaced) + mixAir * (0.46 - eddy.g) * 1.95
                + mixAir * (0.48 - folds.b) * 0.52;
  float front = smoothstep(0.0, min(18.0, uFireLen * 0.40), uFireLen - along + (eddy.g - 0.54) * 10.0 * mixAir);
  float base = uFire.w * smoothstep(-0.9, 0.9, along) * front;
  float feeding = smoothstep(-4.5, 8.0, along - uFireCut + shear.x * 18.0);
  float fuel = 1.0 - smoothstep(91.0, 209.0, down);
  float clumps = smoothstep(0.34, 0.61, eddy.g * 0.78 + folds.r * 0.22);
  float body = 1.0 - smoothstep(0.44, 1.13, surface);
  float fold = smoothstep(0.35, 0.71, eddy.g) * smoothstep(0.34, 0.61, folds.b);
  float flame = base * feeding * fuel * body * mix(1.0, 0.13 + clumps * 1.12, mixAir);

  float core = 1.0 - smoothstep(0.10, 0.91, surface);
  float heat = clamp(0.33 + core * 0.54 + fold * mixAir * 0.47 - age * 0.31, 0.0, 1.0);
  float soot = base * mixAir * (1.0 - smoothstep(0.85, 1.81, surface));
  soot *= smoothstep(0.31, 0.68, eddy.b * 0.65 + folds.g * 0.35)
        * (0.27 + age * 0.65) * (1.0 - body * feeding * 0.67);
  return vec3(flame * (0.118 + 0.15 * exp(-down * 0.072)), heat, soot * 0.082);
}

// Clip to a cylinder enclosing the full turbulent jet. Distant fire can be
// narrower than a single atmosphere step, so land a sample at its entrance
// and use smaller intervals only while the ray is near the flame.
bool fireRange(vec3 ro, vec3 rd, vec3 rise, float limit, out float lo, out float hi) {
  lo = 0.0; hi = limit;
  if (uFire.w < 0.002) return false;
  vec3 rel = ro - uFire.xyz;
  float along = dot(rel, uFireDir), rate = dot(rd, uFireDir);
  if (abs(rate) > 1e-5) {
    float a = (-1.0 - along) / rate, b = (uFireLen - along) / rate;
    lo = max(lo, min(a, b)); hi = min(hi, max(a, b));
  } else if (along < -1.0 || along > uFireLen) return false;
  vec3 origin = rel - along * uFireDir, dir = rd - rate * uFireDir;
  float a = dot(dir, dir), b = dot(origin, dir);
  float radius = fireRadius(uFireLen) * 1.94 + length(fireRise(uFireLen, rise));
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
float lightDepth(vec3 p, vec3 lightDir) {
  float od = 0.0, st = clamp(plumeRadius(max(p.y - uVent.y, 0.0), uPlume.y) * 0.23, 7.0, 51.0);
  vec3 q = p;
  for (int i = 0; i < 5; i++) {
    q += lightDir * st;
    od += plume(q, i > 1).x * st;
    st *= 1.72;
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
  vec3 lightDir = keyDirection();
  float mu = dot(rd, lightDir);
  float phase = mix(hg(mu, 0.52), hg(mu, -0.2), 0.40) * 4.0 * PI;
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
  vec3 rise = uFire.w > 0.002 ? fireLift() : vec3(0.0);
  bool throughFire = uFireLen > 0.01 && fireRange(ro, rd, rise, tMax, fireStart, fireEnd);
  int budget = N + (throughFire ? 38 : 0);

  for (int i = 0; i < 126; i++) {
    if (i >= budget || t >= tMax || T < 0.012) break;
    vec3 begin = ro + rd * t;
    float pd = plumeDist(begin);
    float fine = clamp(plumeRadius(clamp(begin.y - uVent.y, 0.0, uPlume.y), uPlume.y) * 0.18, 5.1, 70.0);
    float stp = min(tMax - t, min(st, max(pd * 0.7, fine)));
    bool inFire = throughFire && t >= fireStart - 0.001 && t < fireEnd;
    if (throughFire && t < fireEnd) {
      if (t < fireStart - 0.001) stp = min(stp, fireStart - t);
      else {
        vec3 d = begin - uFire.xyz;
        float along = dot(d, uFireDir), x = max(0.0, along);
        vec3 axis = uFireDir * along + fireRise(x, rise);
        float empty = (length(d - axis) - fireRadius(x) * 1.94) * 0.66;
        float fineFire = clamp(fireRadius(x) * 0.28, 0.48, 5.3);
        stp = min(min(stp, fireEnd - t), max(empty, fineFire));
      }
    }
    if (uBlast.w > 0.01 && begin.y < uVent.y + 60.0
      && distance(begin.xz, uVent.xz) < uBlast.z + 184.0) stp = min(stp, 26.0);
    // A midpoint on the fire segment keeps bright flame threads from turning
    // into a screen-space stipple when the camera moves across thin folds.
    vec3 p = begin + rd * (stp * (inFire ? 0.5 : jitter));
    vec2 pl = plume(p, false);
    vec4 ground = p.y < 520.0 ? fieldAt(p.xz) : vec4(-999.0, -999.0, 600.0, 600.0);
    float hz = haze(p, ground.g);
    vec2 fu = fume(p, ground);
    float ash = ashCurrent(p, ground);
    vec3 fi = inFire ? fire(p, rise) : vec3(0.0);
    float sigma = pl.x + hz + fu.x + fi.x + fi.z + ash;

    if (sigma > 1e-6) {
      // ── scattering ──
      vec3 key = keyColor(p.y);
      float od = pl.x > 0.00008 || (pd < 135.0 && hz + fu.x + ash > 0.00006) ? lightDepth(p, lightDir) : 0.0;
      od += ash * 130.0;
      // Beer + powder: dark crevices, bright silver edges.
      float beer = exp(-od * 0.9);
      float powder = 1.0 - exp(-od * 2.2 - 0.25);
      vec3 direct = key * beer * mix(1.0, powder * 1.5, 0.5) * phase;
      vec3 amb = skyAmb * (0.45 + 0.55 * exp(-od * 0.35));

      // Ash is dark; steam and haze are pale.
      float darkAsh = smoothstep(0.18, 0.84, uErupt) * ashArrival(p.y - uVent.y);
      vec3 albAsh = mix(vec3(0.34, 0.32, 0.30), vec3(0.22, 0.195, 0.177), darkAsh);
      // Fresh ash low in the column is loaded with lithics and far darker
      // than the dilute, sunlit cauliflower higher up.
      albAsh *= mix(0.58, 1.0, smoothstep(40.0, 420.0, p.y - uVent.y) + (1.0 - darkAsh) * 0.5);
      vec3 albHaze = mix(vec3(0.80, 0.81, 0.83), vec3(0.52, 0.49, 0.45), uAsh);
      vec3 scattering = albHaze * (hz + fu.x * 0.5) + albAsh * (pl.x + fu.x * 0.5 + ash * 0.83)
                      + vec3(0.28, 0.25, 0.23) * fi.z;

      // Lit from below by the vent and the flows.
      vec3 toV = uVent - p;
      float rv2 = dot(toV, toV);
      // An erupting column is lit red from beneath for hundreds of metres:
      // the incandescent crater is a huge, low area light. Its reach is
      // limited by the ash between it and the sample, not by the sample's
      // own density, which used to black out exactly the dense underside
      // that should glow most.
      // Only a paroxysm floods the column with this light; a fuming or
      // restless vent lights just the steam right above the throat.
      float paroxysm = smoothstep(0.42, 1.0, uErupt);
      vec3 glow = vec3(1.0, 0.27, 0.045) * uLavaPower * (0.40 + 0.82 * uErupt + 0.55 * paroxysm) * 9700.0 / (rv2 + 7400.0);
      glow *= exp(-max(p.y - uVent.y, 0.0) / (76.0 + 90.0 * uErupt + 230.0 * paroxysm)) * exp(-pl.x * mix(31.0, 7.0, paroxysm));
      vec4 F = ground;
      glow += vec3(1.0, 0.24, 0.043) * uLavaPower
           * exp(-max(F.b, 0.0) / 13.0 - max(p.y - F.r, 0.0) / 19.0) * 0.26;

      // Lightning inside the column.
      vec3 flash = vec3(0.0);
      if (uFlash.w > 0.001) {
        vec3 toF = towardFlash(p);
        flash = vec3(0.69, 0.80, 1.0) * uFlash.w * 76000.0 / (dot(toF, toF) + 12500.0);
      }

      // The dragon's fire lights the smoke around it.
      vec3 toD = uFire.xyz + uFireDir * uFireLen * 0.4 - p;
      vec3 fl = vec3(1.0, 0.34, 0.07) * uFire.w * 1200.0 / (dot(toD, toD) + 700.0);

      vec3 S = scattering * (direct + amb + glow + flash + fl);
      // Some daylight continues scattering through the lit ash into the
      // shaded side. The umbrella retains detail even when it goes opaque.
      vec3 softAshLight = (key * 0.053 + skyAmb * 0.37) * (1.0 - exp(-od * 0.16));
      S += (pl.x + ash * 0.65) * albAsh * softAshLight;
      // Highlight the moon-facing fringes at night. Dense folds still
      // absorb this light, with warm color restricted to the vent below.
      float moonEdge = exp(-od * 0.49) * (0.36 + 0.64 * clamp(pl.x * 75.0, 0.0, 1.0));
      S += pl.x * uMoonCol * moonEdge * 1.36;

      // ── emission ──
      vec3 E = blackbody(pl.y * 0.87) * pl.x * (3.9 + 2.1 * uBlast.y) * uLavaPower;
      E += blackbody(fu.y * 0.5) * fu.x * 1.2 * uLavaPower;
      vec3 flame = mix(vec3(0.35, 0.018, 0.002), vec3(3.45, 0.62, 0.058), smoothstep(0.09, 0.68, fi.y));
      flame = mix(flame, vec3(5.1, 2.32, 0.69), smoothstep(0.59, 1.0, fi.y));
      E += flame * fi.x;

      float a = exp(-sigma * stp);
      L += T * (S + E) * (1.0 - a) / sigma;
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
        // A real condensation shell is torn and patchy and gone within a
        // few hundred metres; a clean sphere rim reads as a CG dome.
        vec3 dirV = normalize(hp - uVent);
        vec4 tear = textureLod(tNoise3, dirV * 1.7 + vec3(0.0, uPlume.z * 0.0004, 0.0), 0.0);
        float patchy = smoothstep(0.42, 0.78, tear.r * 0.65 + tear.g * 0.55);
        float steam = rim * uPlume.w * 0.30 * up * patchy * exp(-uPlume.z / 520.0);
        L += T * (skyAmb + sunAt(hp.y) * 0.13) * steam;
      }
    }
  }

  gl_FragColor = vec4(L, T);
}
`;
