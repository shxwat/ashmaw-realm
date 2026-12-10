/**
 * The grade pass — one fragment shader carrying most of the "film" look, because
 * eight separate full-screen passes would cost eight full-screen reads.
 *
 * In order:
 *   god rays        radial occlusion-aware blur from the sun's screen position,
 *                   masked by luminance so only the bright sky streaks
 *   motion blur     directional smear along the camera's screen-space velocity
 *   chromatic ab.   radial channel separation, zero at centre
 *   lens dirt       screen-space grime lit by the frame's own bloom energy
 *   grade           lift / gamma / gain, saturation, tone contrast
 *   vignette        natural + optional anamorphic squeeze
 *   grain           animated, luminance-weighted so shadows grain more
 */
import * as THREE from 'three';
import { CINEMATIC_VERT, CINEMATIC_FRAG } from '../shaders/fx/cinematic.glsl.js';

export const CinematicShader = {
  name: 'CinematicShader',
  uniforms: {
    tDiffuse:      { value: null },
    tDirt:         { value: null },
    tSceneDepth:   { value: null },
    uTime:         { value: 0 },
    uResolution:   { value: new THREE.Vector2(1, 1) },

    uSunScreen:    { value: new THREE.Vector2(0.5, 0.9) },
    uSunRadius:    { value: 0.004 },
    uSunVisible:   { value: 0 },
    uGodRays:      { value: 0.16 },
    uGodDecay:     { value: 0.96 },

    uMotion:       { value: new THREE.Vector2(0, 0) },
    uMotionAmount: { value: 0.5 },

    uChroma:       { value: 0.55 },
    uDirt:         { value: 0.075 },
    uVignette:     { value: 0.9 },
    uGrain:        { value: 0.55 },
    uExposure:     { value: 1.0 },
    uContrast:     { value: 1.06 },
    uSaturation:   { value: 1.08 },
    uLift:         { value: new THREE.Color(0.02, 0.012, 0.03) },
    uGain:         { value: new THREE.Color(1.04, 0.99, 0.94) },
    uShadowTint:   { value: new THREE.Color(0.18, 0.22, 0.42) },
    uHighlightTint:{ value: new THREE.Color(1.06, 0.96, 0.84) },
    uToneMapped:   { value: 0 },
    uHalation:     { value: 0.5 },

    // pressure-wave refraction: xy screen centre, z radius (uv-y units), w strength
  },

  vertexShader: CINEMATIC_VERT,

  fragmentShader: CINEMATIC_FRAG,
};
