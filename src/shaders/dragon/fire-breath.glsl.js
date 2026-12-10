/**
 * GLSL for dragon/FireBreath.js.
 */

export const SPARK_VERT = (SPARK_LIFE) => /* glsl */`
attribute vec3 aVelocity;
attribute float aBirth;
attribute float aSeed;
uniform float uTime;
varying float vLife;
varying float vSeed;

void main() {
  float age = max(0.0, uTime - aBirth);
  float duration = mix(0.62, ${SPARK_LIFE.toFixed(2)}, aSeed);
  vLife = age / duration;
  vSeed = aSeed;
  if (vLife >= 1.0) {
    gl_Position = vec4(2.0, 0.0, 0.0, 1.0);
    gl_PointSize = 1.0;
    return;
  }
  float drag = (1.0 - exp(-age * 1.22)) / 1.22;
  vec3 p = position + aVelocity * drag - vec3(0.0, 4.9 * age * age, 0.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp((155.0 + 380.0 * aSeed) / max(-mv.z, 1.0), 1.0, 5.0);
}`;

export const SPARK_FRAG = /* glsl */`
precision highp float;
uniform float uTime;
varying float vLife;
varying float vSeed;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float edge = 1.0 - smoothstep(0.08, 0.5, length(uv));
  float cooling = 1.0 - smoothstep(0.09, 1.0, vLife);
  float shimmer = 0.78 + 0.22 * sin(uTime * (13.0 + 17.0 * vSeed) + vSeed * 97.0);
  vec3 col = mix(vec3(1.6, 0.12, 0.015), vec3(3.9, 1.58, 0.36), cooling);
  gl_FragColor = vec4(col, edge * edge * cooling * shimmer * 0.72);
}`;
