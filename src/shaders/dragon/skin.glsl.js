/**
 * GLSL for dragon/Dragon.js.
 */

export const HIDE_VERT_COMMON = /* glsl */`#include <common>
        attribute vec3 aSkin;
        varying vec3 vSkin;`;

export const HIDE_BEGIN_VERTEX = /* glsl */`#include <begin_vertex>
        vSkin = aSkin;`;

export const HIDE_FRAG_COMMON = /* glsl */`#include <common>
        varying vec3 vSkin;
        uniform sampler2D uDgCavity;
        uniform vec3 uDgFirePos;
        uniform vec3 uDgFireColor;
        uniform float uDgFire;`;

export const HIDE_COLOR = /* glsl */`#include <color_fragment>
        // Scales: crowns catch light, the gaps between them go dark and matte.
        float dgSkin = vSkin.x * (1.0 - vSkin.y);
        float dgCav = texture2D(uDgCavity, vNormalMapUv).r;
        vec2 scales = vNormalMapUv;
        float mottles = sin(scales.x * 9.0 + sin(scales.y * 13.0))
                      * sin(scales.y * 17.0 - sin(scales.x * 12.0));
        float patches = 0.5 + 0.5 * sin(scales.x * 4.4 - scales.y * 8.7 + mottles * 1.85);
        vec3 pigment = mix(vec3(0.69, 0.76, 0.69), vec3(1.20, 1.05, 0.82), patches);
        diffuseColor.rgb *= mix(vec3(1.0), pigment * (0.59 + 0.60 * dgCav), dgSkin);
        // Belly: broad transverse plates, each shading darker toward its seam.
        float dgCycles = vSkin.z / 1.3;
        float dgFilter = 1.0 - smoothstep(0.12, 0.55, fwidth(dgCycles));
        float dgPl = fract(dgCycles);
        float dgSeam = smoothstep(0.0, 0.07, dgPl) * (1.0 - smoothstep(0.9, 1.0, dgPl));
        dgSeam = mix(0.92, dgSeam, dgFilter);
        dgPl = mix(0.5, dgPl, dgFilter);
        diffuseColor.rgb *= mix(1.0, (0.3 + 0.7 * dgSeam) * (0.7 + 0.3 * dgPl), vSkin.y);`;

export const HIDE_ROUGHNESS = /* glsl */`#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.87 - 0.20 * dgCav + 0.08 * patches, dgSkin);
        roughnessFactor = mix(roughnessFactor, 0.77 - 0.11 * dgSeam, vSkin.y);`;

export const HIDE_NORMAL = /* glsl */`#include <normal_fragment_maps>
        normal = normalize(mix(nonPerturbedNormal, normal, dgSkin));`;

export const HIDE_LIGHTS_END = /* glsl */`#include <lights_fragment_end>
        reflectedLight.directSpecular *= 0.42;
        reflectedLight.indirectSpecular *= 0.70;
        if (uDgFire > 0.001) {
          // The breath is a travelling light; shade the hide by it directly.
          vec3 dgL = (viewMatrix * vec4(uDgFirePos, 1.0)).xyz + vViewPosition;
          float dgD = length(dgL);
          float dgN = max(dot(normal, dgL / max(dgD, 0.001)), 0.0);
          float dgA = 1.0 / (1.0 + dgD * dgD * 0.0016);
          reflectedLight.directDiffuse += uDgFireColor * uDgFire * (dgN * 0.85 + 0.15) * dgA * 1.9 * diffuseColor.rgb;
        }`;

export const MEMBRANE_VERT_COMMON = /* glsl */`#include <common>
        varying vec2 vMemUv;`;

export const MEMBRANE_BEGIN_VERTEX = /* glsl */`#include <begin_vertex>
        vMemUv = uv;`;

export const MEMBRANE_FRAG_COMMON = /* glsl */`#include <common>
        varying vec2 vMemUv;
        uniform vec3 uDgSunDir;
        uniform vec3 uDgSunColor;
        uniform vec3 uDgFirePos;
        uniform vec3 uDgFireColor;
        uniform float uDgFire;`;

export const MEMBRANE_COLOR = /* glsl */`#include <color_fragment>
        // uv.x counts panels (integers lie on the finger bones), uv.y runs
        // from the arm to the trailing edge.
        float dgP = vMemUv.x;
        float dgV = vMemUv.y;
        float dgWob = 0.03 * sin(dgV * 9.0 + dgP * 7.0) + 0.012 * sin(dgV * 23.0 - dgP * 5.0);
        // Vessels fan out with the fingers and fork toward the edge.
        float dgA = abs(fract((dgP + dgWob) * 3.0) - 0.5);
        float dgB = abs(fract((dgP - dgWob * 1.7) * 9.0 + 0.3) - 0.5);
        float dgCoarse = 1.0 - smoothstep(0.10, 0.50, fwidth((dgP + dgWob) * 3.0));
        float dgFine = 1.0 - smoothstep(0.10, 0.50, fwidth((dgP - dgWob * 1.7) * 9.0));
        float dgVein = mix(0.07, 1.0 - smoothstep(0.0, 0.07, dgA), dgCoarse) * 0.7
                     + mix(0.12, 1.0 - smoothstep(0.0, 0.12, dgB), dgFine) * 0.3 * smoothstep(0.25, 0.8, dgV);
        // Skin thickens against each bone and along the arm.
        float dgRib = abs(fract(dgP + 0.5) - 0.5);
        float dgThick = max(1.0 - smoothstep(0.0, 0.1, dgRib), 1.0 - smoothstep(0.0, 0.16, dgV));
        float dgThin = clamp(mix(0.3, 1.0, smoothstep(0.05, 0.95, dgV)) * (1.0 - 0.55 * dgVein) * (1.0 - 0.75 * dgThick), 0.0, 1.0);
        diffuseColor.rgb *= 1.0 - 0.4 * dgVein - 0.35 * dgThick;
        // Stretch marks follow tension in each panel, with fading folds at
        // the arm and a mottled pigment layer visible through backlighting.
        float dgPhase = dgV * 137.0 + dgP * 17.0 + dgWob * 140.0;
        float dgFold = sin(dgPhase) * (1.0 - smoothstep(1.0, 3.14, fwidth(dgPhase)));
        float dgMottle = sin(dgP * 21.0 + sin(dgV * 27.0)) * sin(dgV * 46.0 + dgP * 12.0);
        float dgWeave = dgFold * exp(-dgV * 3.0) * 0.11;
        dgThin *= 1.0 + dgMottle * 0.19 + dgWeave;
        diffuseColor.rgb *= vec3(0.94 + 0.24 * dgV + dgMottle * 0.23 + dgWeave,
                                  0.82 + 0.28 * dgV + dgMottle * 0.16,
                                  0.78 + 0.24 * dgV + dgMottle * 0.12);`;

export const MEMBRANE_LIGHTS_END = /* glsl */`#include <lights_fragment_end>
        // Leather, not lacquer: at grazing angles a low sun otherwise turns
        // the whole upper surface into a white mirror.
        reflectedLight.directSpecular *= 0.18;
        reflectedLight.indirectSpecular *= 0.5;`;

export const MEMBRANE_EMISSIVE = /* glsl */`#include <emissivemap_fragment>
        {
          // Transmission. 'normal' already faces the viewer, so light arriving
          // on the far side has a negative N·L. Gain ≈ transmittance / π against
          // a sun-strength key, so it never out-shines a lit surface.
          vec3 dgSun = normalize((viewMatrix * vec4(uDgSunDir, 0.0)).xyz);
          float dgBack = clamp(dot(-normal, dgSun), 0.0, 1.0);
          totalEmissiveRadiance += uDgSunColor * vec3(0.19, 0.047, 0.013) * dgBack * dgThin;
          if (uDgFire > 0.001) {
            vec3 dgL = (viewMatrix * vec4(uDgFirePos, 1.0)).xyz + vViewPosition;
            float dgD = length(dgL);
            float dgF = clamp(dot(-normal, dgL / max(dgD, 0.001)), 0.0, 1.0) * 0.8 + 0.2;
            totalEmissiveRadiance += uDgFireColor * uDgFire * dgF * dgThin * 0.45 / (1.0 + dgD * dgD * 0.0016);
          }
        }`;
