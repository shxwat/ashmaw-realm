/**
 * GLSL for world/Vegetation.js.
 */

export const FOLIAGE_FRAG_COMMON = /* glsl */`#include <common>
            uniform vec3 uFoliageSunDir;
            uniform vec3 uFoliageSunColor;
          `;

export const FOLIAGE_EMISSIVE = /* glsl */`#include <emissivemap_fragment>
            vec3 incoming = normalize(mat3(viewMatrix) * uFoliageSunDir);
            float transmitted = pow(max(0.0, dot(normalize(vViewPosition), -incoming)), 3.0);
            float daylight = smoothstep(0.0, 0.75, length(uFoliageSunColor));
            totalEmissiveRadiance += diffuseColor.rgb * daylight * vec3(0.14, 0.18, 0.13);
            totalEmissiveRadiance += diffuseColor.rgb * uFoliageSunColor
              * vec3(0.67, 0.88, 0.31) * transmitted * 0.25;
          `;

export const GRASS_PROJECT_VERTEX = /* glsl */`
        float fade = 1.0 - smoothstep(46.0, 87.0, length(cameraPosition - instanceMatrix[3].xyz));
        transformed *= fade;
        #include <project_vertex>
      `;
