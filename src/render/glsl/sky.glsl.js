/**
 * Sky radiance lookup.
 *
 * Single-scattering Rayleigh + Mie through a spherical atmosphere, integrated
 * numerically into a small equirect texture whenever the sun moves. Because it
 * is the real integral rather than a painted gradient, every time of day falls
 * out of one function: the orange band and violet zenith of twilight, the
 * Earth's shadow rising opposite a set sun, and the blue hour after it.
 *
 * Everything else — fog colour, ambient light, water reflections, the dragon's
 * environment map — samples this texture, so the whole frame is lit by the
 * same sky.
 */
export const SKY_LUT_FRAG = /* glsl */`
precision highp float;
in vec2 vUv;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uMoonCol;
uniform float uNight;
uniform float uAsh;
uniform vec3 uNightTint;

const float PI = 3.14159265;
const float RE = 6360e3, RA = 6420e3;
const vec3  BR = vec3(5.8e-6, 13.5e-6, 33.1e-6);
const vec3  BO = vec3(1.6e-6, 4.6e-6, 0.2e-6);       // ozone-ish absorption: blues the twilight zenith
const float BM = 21e-6;
const float HR = 7994.0, HM = 1200.0;

float raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd), c = dot(ro, ro) - r * r;
  float h = b * b - c;
  return h < 0.0 ? -1.0 : -b + sqrt(h);
}

vec3 atmosphere(vec3 rd, vec3 sun) {
  vec3 ro = vec3(0.0, RE + 300.0, 0.0);
  float t1 = raySphere(ro, rd, RA);
  const int N = 20; const int M = 8;
  float mu = dot(rd, sun);
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = 0.72;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu))
           / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  float odR = 0.0, odM = 0.0;
  // Exponential spacing: most of the air is near the viewer.
  float tPrev = 0.0;
  for (int i = 0; i < N; i++) {
    float f = float(i + 1) / float(N);
    float tCur = t1 * f * f;
    float ds = tCur - tPrev;
    vec3 p = ro + rd * (tPrev + ds * 0.5);
    tPrev = tCur;
    float h = length(p) - RE;
    float hr = exp(-h / HR) * ds, hm = exp(-h / HM) * ds;
    odR += hr; odM += hm;
    float tl = raySphere(p, sun, RA);
    float dl = tl / float(M);
    float lR = 0.0, lM = 0.0;
    bool lit = true;
    for (int j = 0; j < M; j++) {
      vec3 q = p + sun * (float(j) + 0.5) * dl;
      float hq = length(q) - RE;
      if (hq < 0.0) { lit = false; break; }
      lR += exp(-hq / HR) * dl; lM += exp(-hq / HM) * dl;
    }
    if (lit) {
      vec3 tau = (BR + BO) * (odR + lR) + BM * 1.1 * (odM + lM);
      vec3 att = exp(-tau);
      sumR += att * hr; sumM += att * hm;
    }
  }
  return 22.0 * (sumR * BR * pR + sumM * BM * pM);
}

void main() {
  float az = (vUv.x - 0.5) * 2.0 * PI;
  float y = vUv.y * vUv.y;
  float r = sqrt(max(0.0, 1.0 - y * y));
  vec3 rd = vec3(cos(az) * r, y, sin(az) * r);
  vec3 col = atmosphere(rd, normalize(uSunDir));
  // Diffuse twilight persists after direct sun disappears below the horizon.
  float twilight = smoothstep(-0.24, -0.065, uSunDir.y) * (1.0 - smoothstep(-0.06, 0.022, uSunDir.y));
  float horizon = exp(-y * 3.1);
  col += twilight * mix(vec3(0.030, 0.061, 0.119), vec3(0.081, 0.115, 0.169), horizon);
  float diffuse = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 smoky = vec3(0.92, 0.91, 0.89) * diffuse * (0.62 - 0.16 * exp(-y * 3.8));
  col = mix(col, smoky, uAsh * 0.85);
  // Single scattering goes black too fast after sunset; multiple scattering and
  // airglow keep a real night sky a deep blue rather than nothing.
  float zen = 1.0 - 0.55 * y;
  vec3 airglow = mix(uNightTint, vec3(0.013, 0.023, 0.044), uNight);
  float moonward = max(dot(rd, uMoonDir), 0.0);
  col += airglow * zen * (1.0 - uAsh * 0.30);
  col += uMoonCol * (0.14 + 0.49 * pow(moonward, 5.0) + 0.42 * pow(moonward, 50.0));
  gl_FragColor = vec4(col, 1.0);
}
`;
