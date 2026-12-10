/**
 * Shared GLSL: uniforms every realm pass reads, hashing/noise, the baked-field
 * lookups, the terrain height function and the sky lookup.
 *
 * Everything that describes *where things are* lives here so the surface pass
 * and the volumetric pass can never disagree about it.
 */
export const COMMON = /* glsl */`
precision highp float;
precision highp sampler3D;

uniform sampler2D tField;     // R height, G blurred height, B lava sdf, A water sdf
uniform sampler2D tMask;      // R relief budget, G coarse slope, B vent distance
uniform sampler2D tSky;       // sky radiance, equirect upper hemisphere
uniform sampler3D tNoise3;    // R value fbm, G worley fbm, B fine worley, A fine value

uniform float uTime;
uniform vec3  uCamPos;
uniform mat4  uCamWorld;
uniform mat4  uInvProj;
uniform mat4  uViewProj;

uniform vec3  uSunDir;        // towards the sun
uniform vec3  uSunCol;        // direct irradiance / pi at sea level
uniform vec3  uSunColHigh;    // the same, 2.5 km up (still lit after the ground is in shadow)
uniform vec3  uMoonDir;
uniform vec3  uMoonCol;
uniform float uNight;         // 0 day … 1 full night
uniform float uAsh;
uniform float uMaxH;          // highest baked terrain point

uniform vec3  uVent;          // crater floor, world space
uniform float uLavaPower;     // incandescence multiplier
uniform float uErupt;         // 0 fuming … 1 paroxysm
uniform vec4  uFlash;         // xyz position, w intensity — lightning inside the column
uniform vec3  uFlashSpan;     // half of the active discharge from source to tip
uniform vec4  uFire;          // xyz the dragon's fire, w intensity
uniform vec3  uFireDir;
uniform float uFireLen;
uniform vec3  uWind;          // xz direction, y speed
uniform float uWindTravel;

const float EXT = 1280.0;
const float SEA = 2.5;
const float RELIEF = 17.0;
const float PI = 3.14159265;
const mat2  M2 = mat2(0.8, -0.6, 0.6, 0.8);

/* ── hashing & noise ─────────────────────────────────────────────────── */

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

/** Value noise with analytic derivatives (quintic), after Quilez. */
vec3 noised(vec2 x) {
  vec2 p = floor(x), f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash12(p), b = hash12(p + vec2(1.0, 0.0));
  float c = hash12(p + vec2(0.0, 1.0)), d = hash12(p + vec2(1.0, 1.0));
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
              du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
float vnoise(vec2 x) { return noised(x).x; }

float fbm(vec2 p) {
  float a = 0.0, b = 0.5;
  for (int i = 0; i < 4; i++) { a += b * vnoise(p); p = M2 * p * 2.03; b *= 0.5; }
  return a;
}

/**
 * Erosion-flavoured fbm: each octave is damped where the accumulated slope is
 * already steep, so detail collects on ridges and valley floors stay smooth —
 * the difference between "noise" and something that looks weathered.
 */
/**
 * Gradient noise with analytic derivatives (quintic), after Quilez. Value
 * noise is flat at every lattice point, and in a lighting normal those flat
 * spots line up into a visible diamond grid across every hillside; gradient
 * noise has a slope at the nodes, so its lattice does not show.
 */
vec2 grad2(vec2 p) {
  // Unnormalised random gradients: no trig, and the lattice still hides.
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy) * 2.0 - 1.0;
}
vec3 gnoised(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = grad2(i), gb = grad2(i + vec2(1.0, 0.0));
  vec2 gc = grad2(i + vec2(0.0, 1.0)), gd = grad2(i + vec2(1.0, 1.0));
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
  vec2 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
         + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
  // Remap to the 0..1 range value noise had, so callers keep their offsets.
  return vec3(0.5 + 0.5 * v * 1.4, d * 0.7);
}

float erode(vec2 p, int oct, float frac) {
  float a = 0.0, b = 1.0;
  vec2 d = vec2(0.0);
  for (int i = 0; i < oct; i++) {
    vec3 n = noised(p);
    d += n.yz;
    float w = (i == oct - 1) ? frac : 1.0;
    a += w * b * n.x / (1.0 + dot(d, d));
    b *= 0.5;
    p = M2 * p * 2.0;
  }
  return a;
}

/**
 * The same erosion field with its analytic gradient (x: value, yz: d/dp).
 * Built on gradient noise, whose lattice does not print a diamond grid into
 * the lighting, and evaluated once per pixel instead of three times for
 * finite differences, which is what pays for the better noise.
 */
vec3 erodeD(vec2 p, int oct, float frac) {
  float a = 0.0, b = 1.0;
  vec2 d = vec2(0.0), g = vec2(0.0);
  mat2 J = mat2(1.0);
  for (int i = 0; i < oct; i++) {
    vec3 n = gnoised(p);
    vec2 dn = transpose(J) * n.yz;          // derivative w.r.t. the input p
    d += n.yz;
    float w = (i == oct - 1) ? frac : 1.0;
    float damp = 1.0 / (1.0 + dot(d, d));
    a += w * b * n.x * damp;
    g += w * b * dn * damp;
    b *= 0.5;
    p = M2 * p * 2.0;
    J = M2 * J * 2.0;
  }
  return vec3(a, g);
}

/* ── baked field ─────────────────────────────────────────────────────── */

vec2 fieldUv(vec2 xz) { return xz * (0.5 / EXT) + 0.5; }
vec4 fieldAt(vec2 xz) { return textureLod(tField, fieldUv(xz), 0.0); }
vec4 maskAt(vec2 xz)  { return textureLod(tMask,  fieldUv(xz), 0.0); }

/** Smooth (B-spline) height lookup — C2, so shading normals have no texel creases. */
float heightSmooth(vec2 xz) {
  vec2 res = vec2(textureSize(tField, 0));
  vec2 st = fieldUv(xz) * res - 0.5;
  vec2 i = floor(st), f = fract(st);
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0) - 1.0 + i, h1 = (w3 / g1) + 1.0 + i;
  float a = textureLod(tField, (vec2(h0.x, h0.y) + 0.5) / res, 0.0).r;
  float b = textureLod(tField, (vec2(h1.x, h0.y) + 0.5) / res, 0.0).r;
  float c = textureLod(tField, (vec2(h0.x, h1.y) + 0.5) / res, 0.0).r;
  float d = textureLod(tField, (vec2(h1.x, h1.y) + 0.5) / res, 0.0).r;
  return mix(mix(a, b, g1.x), mix(c, d, g1.x), g1.y);
}

/** Fine erosion shapes the lighting normal over the baked terrain. */
float terrainHi(vec2 xz, int oct, float frac) {
  float h = heightSmooth(xz);
  float amp = textureLod(tMask, fieldUv(xz), 0.0).r;
  return h + amp * RELIEF * (erode(xz * (1.0 / 150.0), oct, frac) - 0.48);
}

/* ── sky ─────────────────────────────────────────────────────────────── */

vec2 skyUv(vec3 d) {
  return vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, sqrt(clamp(d.y, 0.0, 1.0)));
}
vec3 skyLut(vec3 d)            { return textureLod(tSky, skyUv(d), 0.0).rgb; }
vec3 skyLutBlur(vec3 d, float lod) { return textureLod(tSky, skyUv(d), lod).rgb; }

/** Sky irradiance for a surface facing n — a blurred lookup stands in for the integral. */
vec3 skyAmbient(vec3 n) {
  vec3 up = skyLutBlur(normalize(n + vec3(0.0, 1.3, 0.0)), 4.5);
  vec3 hz = skyLutBlur(normalize(vec3(n.x, 0.22, n.z) + 1e-4), 3.5);
  return mix(hz, up, 0.62) * (0.42 + 0.58 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
}

vec3 sunAt(float y) { return mix(uSunCol, uSunColHigh, clamp(y / 2500.0, 0.0, 1.0)); }
vec3 keyDirection() { return uSunDir.y > -0.026 ? uSunDir : uMoonDir; }
vec3 keyColor(float y) { return uSunDir.y > -0.026 ? sunAt(y) : uMoonCol; }
vec3 towardFlash(vec3 p) {
  vec3 d = uFlash.xyz - p;
  float along = dot(-d, uFlashSpan) / max(dot(uFlashSpan, uFlashSpan), 0.001);
  return d + uFlashSpan * clamp(along, -0.91, 0.91);
}

/** Incandescent rock: deep red → orange → yellow-white. */
vec3 blackbody(float T) {
  T = clamp(T, 0.0, 1.25);
  return vec3(1.55 * T, 0.60 * T * T, 0.26 * T * T * T * T) * smoothstep(0.06, 0.38, T);
}

/* ── aerial perspective ──────────────────────────────────────────────── */

uniform vec3  uFog;      // x density at sea level, y falloff per metre, z sun in-scatter
uniform vec3  uHazeTint;

/** Optical depth through exponential height fog, closed form. */
float fogDepth(vec3 ro, vec3 rd, float t) {
  float b = uFog.y;
  float k = rd.y * b;
  float base = uFog.x * exp(-max(ro.y, 0.0) * b);
  return abs(k) < 1e-5 ? base * t : base * (1.0 - exp(-t * k)) / k;
}

vec3 fogColor(vec3 rd) {
  vec3 flat_ = normalize(vec3(rd.x, 0.045 + max(rd.y, 0.0) * 0.6, rd.z));
  vec3 c = skyLutBlur(flat_, 2.0);
  float mu = max(dot(rd, uSunDir), 0.0);
  c += sunAt(600.0) * uFog.z * pow(mu, 6.0);
  return c * uHazeTint;
}

vec3 applyFog(vec3 col, vec3 ro, vec3 rd, float t) {
  float T = exp(-fogDepth(ro, rd, t));
  return mix(fogColor(rd), col, T);
}
`;

export const FULLSCREEN_VERT = /* glsl */`
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const RAY_SETUP = /* glsl */`
vec3 rayDir(vec2 uv) {
  vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  return normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
}
`;
