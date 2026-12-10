/**
 * GLSL for particles/Atmosphere.js.
 */
import { NOISE_GLSL } from '../lib/noise.glsl.js';

export const FIELD_VERT = /* glsl */`
attribute vec3  aSeed;
attribute float aSize;
attribute float aSpin;

varying float vSeed;
varying float vFade;
varying float vSpin;
varying float vHeat;

uniform float uTime;
uniform vec3  uCameraPos;
uniform vec3  uCell;         // half-extents of the wrap volume
uniform vec2  uWindDir;
uniform float uWindTravel;
uniform float uFall;         // + = sinks, - = rises
uniform float uTurbulence;
uniform float uSizeScale;
uniform float uDrift;        // horizontal advection multiplier
uniform float uEmberMood;
uniform float uSpawnJitter;
uniform float uNearFade;

${NOISE_GLSL}

void main(){
  vSeed = aSeed.x;
  vSpin = aSpin;

  vec3 p = position;

  // Advection.
  float t = uTime;
  p += vec3(uWindDir.x, 0.0, uWindDir.y) * (uWindTravel * uDrift / 4.5);
  p.y -= uFall * t;

  // Turbulence: two octaves of curl at different scales/rates.
  vec3 q = p * 0.004 + vec3(0.0, t * 0.03, 0.0);
  vec3 c1 = curlNoise(q);
  vec3 c2 = curlNoise(q * 4.3 + 11.7);
  p += (c1 * 26.0 + c2 * 7.0) * uTurbulence;

  // Flutter — ash and leaves scull sideways as they fall.
  p.x += sin(t * (0.7 + aSeed.y) + aSeed.z * 30.0) * 2.4 * uTurbulence;
  p.z += cos(t * (0.6 + aSeed.z) + aSeed.y * 30.0) * 2.4 * uTurbulence;

  // Wrap into a cell that follows the camera.
  vec3 rel = p - uCameraPos;
  rel = mod(rel + uCell, uCell * 2.0) - uCell;
  vec3 world = uCameraPos + rel;

  // Fade at the cell boundary so wrapping is invisible.
  vec3 edge = 1.0 - smoothstep(vec3(0.55), vec3(1.0), abs(rel) / uCell);
  vFade = min(min(edge.x, edge.y), edge.z);

  // Embers cool as they rise; ash never glows.
  vHeat = clamp(1.0 - abs(rel.y) / (uCell.y * 0.7), 0.0, 1.0);

  vec4 mv = modelViewMatrix * vec4(world, 1.0);
  // Keep large ash sprites out of the lens. Without this near fade, the
  // camera-following particle cell can place an ash card a metre away, which
  // reads as a huge white bokeh blob instead of distant airborne ash.
  vFade *= smoothstep(uNearFade, uNearFade * 2.35, -mv.z);
  gl_Position = projectionMatrix * mv;
  float pixels = aSize * uSizeScale * (330.0 / max(-mv.z, 1.0));
  vFade *= smoothstep(0.23, 1.25, pixels);
  gl_PointSize = max(1.0, pixels);
}`;

export const FIELD_FRAG = /* glsl */`
precision highp float;
varying float vSeed;
varying float vFade;
varying float vSpin;
varying float vHeat;

uniform sampler2D uSprite;
uniform int   uMode;         // 0 sprite, 1 ember, 2 streak, 3 flake
uniform vec3  uColor;
uniform float uOpacity;
uniform float uTime;
uniform float uEmberMood;
uniform vec3  uSkyTint;

${NOISE_GLSL}

void main(){
  vec2 uv = gl_PointCoord - 0.5;
  float a = 0.0;
  vec3 col = uColor;

  if (uMode == 0) {                       // soft sprite (dust, ash cloud)
    vec4 s = texture2D(uSprite, gl_PointCoord);
    a = s.a;
    col *= 0.7 + s.a * 0.6;
  } else if (uMode == 1) {                // ember: hot core + halo, flickering
    float r = length(uv);
    float flick = 0.55 + 0.45 * sin(uTime * (18.0 + vSeed * 26.0) + vSeed * 60.0);
    float core = 1.0 - smoothstep(0.0, 0.14, r);
    float halo = 1.0 - smoothstep(0.05, 0.5, r);
    a = clamp(core + halo * 0.55, 0.0, 1.0) * flick;
    col = fireRamp(0.45 + core * 0.55) * (0.9 + core * 1.8) * uEmberMood;
  } else if (uMode == 2) {                // wind streak
    /**
     * Rotate into the streak's own frame, then draw a thin capsule.
     *
     * The axis scales have to be chosen so the falloff actually *completes*
     * inside the quad. gl_PointCoord gives uv in [-0.5, 0.5] here, so the
     * largest |r.x| a fragment can reach is 0.5 — and the previous scale of
     * 0.16 put the maximum possible d along the streak's length at 0.08,
     * nowhere near the 0.5 threshold where alpha reaches zero. The result was
     * a bar at constant alpha running clean off the edge of its own sprite:
     * the streak never faded out, it was simply clipped by the quad, which is
     * why storms filled the screen with hard-edged translucent rectangles.
     *
     * 1.05 on the long axis means d crosses the threshold just before the
     * sprite boundary, so the capsule closes properly at both ends.
     */
    float c = cos(vSpin), s = sin(vSpin);
    vec2 r = vec2(uv.x * c - uv.y * s, uv.x * s + uv.y * c);
    float d = length(vec2(r.x * 1.05, r.y * 5.2));
    a = (1.0 - smoothstep(0.16, 0.5, d)) * 0.5;
  } else {                                // flake / leaf: rotating quad
    float c = cos(vSpin + uTime * 2.0), s = sin(vSpin + uTime * 2.0);
    vec2 r = vec2(uv.x * c - uv.y * s, uv.x * s + uv.y * c) + 0.5;
    if (r.x < 0.0 || r.x > 1.0 || r.y < 0.0 || r.y > 1.0) discard;
    vec4 t = texture2D(uSprite, r);
    a = t.a;
    col *= t.rgb * 1.6;
  }

  // Unlit particles are the classic giveaway: at night they float as grey
  // blobs on a black ground. Tie the non-emissive modes to ambient brightness.
  if (uMode == 0 || uMode == 3) {
    float amb = clamp(dot(uSkyTint, vec3(0.33)) * 3.1, 0.18, 1.5);
    col *= amb;
  }
  a *= vFade * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(col, a);
}`;

export const RAIN_VERT = /* glsl */`
        attribute float aSeed;
        attribute float aLen;
        varying float vFade;
        varying float vSeed;
        uniform float uTime, uSpeed, uWindStrength;
        uniform vec3 uCameraPos, uCell;
        uniform vec2 uWindDir;
        void main(){
          vSeed = aSeed;
          vec3 p = position;
          p.y -= uTime * uSpeed * (0.75 + aSeed * 0.5);
          p.xz += uWindDir * uTime * uWindStrength * 16.0;
          vec3 rel = mod(p - uCameraPos + uCell, uCell * 2.0) - uCell;
          vec3 w = uCameraPos + rel;
          vec3 edge = 1.0 - smoothstep(vec3(0.6), vec3(1.0), abs(rel) / uCell);
          vFade = min(min(edge.x, edge.y), edge.z);
          vec4 mv = modelViewMatrix * vec4(w, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (1.0 + aLen * 0.35) * (300.0 / max(-mv.z, 1.0));
        }`;

export const RAIN_FRAG = /* glsl */`
        varying float vFade;
        varying float vSeed;
        uniform float uOpacity;
        void main(){
          vec2 uv = gl_PointCoord - 0.5;
          // Vertical capsule — the drop's motion blur.
          float d = length(vec2(uv.x * 6.0, uv.y * 0.9));
          float a = (1.0 - smoothstep(0.1, 0.5, d)) * vFade * uOpacity;
          if (a < 0.006) discard;
          gl_FragColor = vec4(vec3(0.72, 0.80, 0.92), a);
        }`;
