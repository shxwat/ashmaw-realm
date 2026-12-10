/**
 * GLSL for materials/MaterialLibrary.js.
 */
import { NOISE_GLSL, AX_GLOBALS } from '../lib/noise.glsl.js';
import { WIND_GLSL } from '../lib/wind.glsl.js';

export const WIND_VERT_COMMON = (flexExpr) => /* glsl */`#include <common>
        ${flexExpr === 'aFlex' ? 'attribute float aFlex;' : ''}
        uniform float uWindFreq;
        uniform float uWindAmp;
        ${WIND_GLSL}
      `;

export const WIND_BEGIN_VERTEX = (flexExpr) => /* glsl */`#include <begin_vertex>
        {
          mat3 m3 = mat3(modelMatrix);
          #ifdef USE_INSTANCING
            m3 = m3 * mat3(instanceMatrix);
          #endif
          vec3 sc = vec3(length(m3[0]), length(m3[1]), length(m3[2])) + 1e-5;
          mat3 rot = mat3(m3[0]/sc.x, m3[1]/sc.y, m3[2]/sc.z);

          vec4 wp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wp = instanceMatrix * wp;
          #endif
          wp = modelMatrix * wp;

          vec3 woff = windOffset(wp.xyz, 1.0 - clamp(${flexExpr}, 0.0, 1.0), uWindFreq) * uWindAmp;
          transformed += (transpose(rot) * woff) / sc;
        }
      `;

export const AMBIENT_VERT_COMMON = /* glsl */`#include <common>
        varying vec3 vWPos_x;
        varying vec3 vWNrm_x;
        varying float vLocalY_x;
      `;

export const AMBIENT_WORLDPOS = /* glsl */`#include <worldpos_vertex>
        vec4 wpx = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpx = instanceMatrix * wpx;
        #endif
        vWPos_x = (modelMatrix * wpx).xyz;
        vLocalY_x = transformed.y;
        // transformedNormal already includes inverse scale, instance rotation,
        // and the model normal matrix. Bring it back from view to world space.
        vWNrm_x = normalize(transformedNormal * mat3(viewMatrix));
      `;

export const AMBIENT_FRAG_COMMON = /* glsl */`#include <common>
        varying vec3 vWPos_x;
        varying vec3 vWNrm_x;
        varying float vLocalY_x;
        uniform float uAshAmount, uWetAmount;
        uniform float uMicroNormal, uMicroScale, uGrimeAmount;
        ${AX_GLOBALS}
        ${NOISE_GLSL}
      `;

export const AMBIENT_NORMAL = /* glsl */`#include <normal_fragment_maps>
        {
          if (uMicroNormal > 0.025) {
          // One height sample and screen derivatives replace three 4-octave
          // samples. Surface gradients work on walls, roofs and rotated instances.
          vec3 nW = normalize(normal * mat3(viewMatrix));
          vec3 dpX = dFdx(vWPos_x), dpY = dFdy(vWPos_x);
          float h = fbm(vWPos_x * uMicroScale, 3);
          // A texture-perturbed normal can become tangent to the surface.
          // Keep the Jacobian on the geometric surface at grazing angles.
          vec3 surfaceN = normalize(cross(dpX, dpY));
          vec3 rX = cross(dpY, surfaceN), rY = cross(surfaceN, dpX);
          float det = dot(dpX, rX);
          vec3 grad = (dFdx(h) * rX + dFdy(h) * rY)
                    * sign(det) / max(abs(det), 1e-6);
          float footprint = max(length(dpX), length(dpY)) * uMicroScale;
          float fade = 1.0 - smoothstep(0.08, 0.35, footprint);
          vec3 pertW = normalize(nW - grad * uMicroNormal * 3.0 * fade);
          normal = normalize(mat3(viewMatrix) * pertW);
          }
        }
      `;

export const AMBIENT_COLOR = /* glsl */`#include <color_fragment>
        {
          float up = clamp(vWNrm_x.y, 0.0, 1.0);
          float grit = fbm(vWPos_x * 0.06, 3) * 0.5 + 0.5;
          float ash = uAshLoad * uAshAmount * pow(up, 1.6) * (0.55 + 0.45 * grit);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.285, 0.28), clamp(ash, 0.0, 0.85));

          float slopeGrime = smoothstep(0.18, 0.82, 1.0 - up);
          float cavities = 1.0 - smoothstep(0.28, 0.72, grit);
          diffuseColor.rgb *= 1.0 - cavities * slopeGrime * uGrimeAmount * 0.28;
          #ifdef WEATHERED_PLASTER
            float splash = 1.0 - smoothstep(0.72, 2.6, vLocalY_x + grit * 0.78);
            float runoff = smoothstep(0.54, 0.78, 0.5 + 0.5 * snoise(vWPos_x * vec3(0.62, 0.073, 0.62)));
            diffuseColor.rgb *= mix(vec3(1.0), vec3(0.58, 0.51, 0.43), splash * slopeGrime);
            diffuseColor.rgb *= 1.0 - runoff * slopeGrime * 0.22;
          #endif

          float wet = uWetness * uWetAmount;
          diffuseColor.rgb *= 1.0 - 0.34 * wet;
        }
      `;

export const AMBIENT_ROUGHNESS = /* glsl */`#include <roughnessmap_fragment>
        {
          float wet = uWetness * uWetAmount * clamp(vWNrm_x.y * 1.3, 0.0, 1.0);
          roughnessFactor = mix(roughnessFactor, 0.14, wet * 0.8);
        }
      `;

export const AMBIENT_EMISSIVE = /* glsl */`#include <emissivemap_fragment>
        if (uFireIntensity > 0.001) {
          vec3  toFire = uFirePos - vWPos_x;
          float dist   = length(toFire);
          vec3  L      = toFire / max(dist, 0.001);
          float ndl    = clamp(dot(normalize(vWNrm_x), L), 0.0, 1.0);
          // inverse-square with a soft knee so nearby walls don't blow out
          float atten  = 1.0 / (1.0 + dist * dist * 0.0016);
          float flick  = 0.95 + 0.05 * sin(uTime * 7.0 + dist * 0.065);
          totalEmissiveRadiance += uFireColor * (ndl * 0.85 + 0.15) * atten
                                 * uFireIntensity * flick * 1.9 * diffuseColor.rgb;
        }
      `;

export const FADE_FRAG_COMMON = /* glsl */`#include <common>
        uniform float uFadeStart, uFadeEnd;
      `;

export const FADE_CLIPPING = /* glsl */`#include <clipping_planes_fragment>
        {
          float axDist = length(cameraPosition - vWPos_x);
          float axFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, axDist);
          if (axFade < hash12(gl_FragCoord.xy)) discard;
        }
      `;

export const OBSIDIAN_COLOR = /* glsl */`#include <color_fragment>
            {
              float dorsal = clamp(vWNrm_x.y * 0.5 + 0.5, 0.0, 1.0);
              vec3 darkDorsal = vec3(0.20, 0.18, 0.19);
              vec3 bellyColor = vec3(0.34, 0.19, 0.13);
              diffuseColor.rgb *= mix(bellyColor, darkDorsal, dorsal);
            }
          `;

export const OBSIDIAN_EMISSIVE = /* glsl */`#include <emissivemap_fragment>
            {
              /**
               * Ember glow through the underbelly.
               *
               * This is emissive, so it is added *after* the lighting solve and
               * owes nothing to the light rig — which is exactly how it managed
               * to be the single brightest thing on the creature. Measured with
               * every light in the scene set to zero intensity, the torso still
               * rendered at (250,176,79): a nearly-saturated orange. The body
               * is a tube, so side-on most of its visible surface has a normal
               * pointing somewhat downward (dorsal < 0.5), pow(1-dorsal, 2) was
               * therefore large over most of the silhouette rather than just
               * the belly, and at 0.75 strength it buried the dark obsidian
               * hide under a self-lit cream wash. That is why the dragon read
               * as a pale airliner fuselage instead of a black scaled animal.
               *
               * A much higher exponent confines it to genuinely down-facing
               * surfaces, and a much lower gain keeps it as a hint of heat
               * rather than a light source.
               */
              float dorsal = clamp(vWNrm_x.y * 0.5 + 0.5, 0.0, 1.0);
              float bellyGlow = pow(1.0 - dorsal, 5.0);
              float pulse = 0.8 + 0.2 * sin(uTime * 1.6);
              totalEmissiveRadiance += vec3(1.0, 0.32, 0.08) * bellyGlow * pulse * 0.16;

              // Rim light. Kept deliberately weak for the same reason: it is
              // unlit energy, and a fresnel term covers a lot of a curved
              // silhouette.
              vec3 Vd = normalize(cameraPosition - vWPos_x);
              float fres = pow(1.0 - clamp(dot(normalize(vWNrm_x), Vd), 0.0, 1.0), 4.0);
              totalEmissiveRadiance += uSkyColor * fres * 0.12;
            }
          `;
