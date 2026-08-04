/**
 * Shared wind displacement.
 *
 * One function, used by trees, grass, banners, leaves and reeds — so every
 * moving plant in the realm agrees on gust phase and direction. That coherence
 * is what makes wind read as *weather* rather than as per-object wobble.
 */
import { AX_GLOBALS } from './noise.glsl.js';

export const WIND_GLSL = /* glsl */`
${AX_GLOBALS}
#ifndef AX_WIND_INCLUDED
#define AX_WIND_INCLUDED

/**
 * @param worldPos  world-space position of the vertex
 * @param stiffness 0 = tip (max sway), 1 = root (locked)
 * @param freq      per-object frequency multiplier
 */
vec3 windOffset(vec3 worldPos, float stiffness, float freq){
  float flex = 1.0 - clamp(stiffness, 0.0, 1.0);
  if (flex <= 0.001) return vec3(0.0);

  // Travelling gust front: a slow wave moving downwind across the whole map.
  float travel = dot(worldPos.xz, uWindDir) * 0.0045;
  float gust   = 0.55 + 0.45 * sin(uTime * 0.31 - travel * 1.7 + uGustPhase);
  gust *= 0.75 + 0.35 * sin(uTime * 0.11 - travel * 0.4);

  // Two detuned oscillators avoid a metronome feel.
  float t  = uTime * freq;
  float a  = sin(t * 1.9 - travel * 5.0);
  float b  = sin(t * 3.7 + worldPos.y * 0.09 + travel * 3.0) * 0.42;
  float sway = (a + b) * gust * uWindStrength;

  vec3 lateral = vec3(uWindDir.x, 0.0, uWindDir.y) * sway;
  vec3 flutter = vec3(-uWindDir.y, 0.0, uWindDir.x) * sway * 0.35
               * sin(t * 5.3 + worldPos.x * 0.2);

  // Bending shortens vertical reach slightly — keeps volume believable.
  float droop = -abs(sway) * 0.16;
  return (lateral + flutter + vec3(0.0, droop, 0.0)) * flex * flex;
}
#endif
`;
