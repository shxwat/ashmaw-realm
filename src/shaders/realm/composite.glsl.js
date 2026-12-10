/**
 * GLSL for render/Realm.js.
 */
import { COMMON, RAY_SETUP } from './common.glsl.js';

export const COMPOSITE_FRAG = /* glsl */`
${COMMON}
${RAY_SETUP}
in vec2 vUv;
uniform sampler2D tScene;
uniform highp sampler2D tDepth;
uniform sampler2D tVol;
uniform mat4 uProj;
uniform vec3 uCamFwd;

float viewDepth(float d) {
  return uProj[3][2] / (d * 2.0 - 1.0 + uProj[2][2]);
}

// Gather the same four samples as a bilinear upscale, weighting each by the
// scene depth it was integrated to. A plume behind a roof stays behind it.
vec4 mediaAtDepth(float zv) {
  ivec2 size = textureSize(tVol, 0);
  vec2 st = vUv * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(st));
  vec2 f = fract(st);
  float weights = 0.0;
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    ivec2 point = clamp(base + ivec2(i,j), ivec2(0), size - 1);
    vec2 uv = (vec2(point) + 0.5) / vec2(size);
    float z = viewDepth(textureLod(tDepth, uv, 0.0).r);
    float rel = abs(z - zv) / (1.5 + 0.085 * min(z, zv));
    vec2 w = mix(1.0 - f, f, vec2(i,j));
    float wv = w.x * w.y / (1.0 + rel * rel * rel * rel);
    sum += texelFetch(tVol, point, 0) * wv;
    weights += wv;
  }
  // An isolated sub-pixel foreground detail may have no matching media ray.
  return mix(vec4(0,0,0,1), sum / max(weights, 1e-8), smoothstep(0.0001, 0.022, weights));
}

void main() {
  vec3 col = texture(tScene, vUv).rgb;
  float d = texture(tDepth, vUv).r;
  float zv = viewDepth(d);
  vec3 rd = rayDir(vUv);
  if (d < 0.99999) {
    float t = zv / max(dot(rd, uCamFwd), 1e-3);
    col = applyFog(col, uCamPos, rd, t);
  }
  vec4 v = mediaAtDepth(zv);
  col = col * v.a + v.rgb;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

export const ENV_VERT = 'out vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }';

export const ENV_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tSky;
uniform vec3 uGround;
uniform vec3 uGlow;
in vec3 vDir;
const float PI = 3.14159265;
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, sqrt(clamp(d.y, 0.0, 1.0)));
  vec3 sky = textureLod(tSky, uv, 1.0).rgb;
  // Below the horizon: dark ground, warmed by whatever is burning down there.
  vec3 ground = sky * uGround + uGlow * smoothstep(0.0, -0.9, d.y);
  gl_FragColor = vec4(mix(sky, ground, smoothstep(0.02, -0.08, d.y)), 1.0);
}
`;
