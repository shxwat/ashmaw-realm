/**
 * GLSL for events/Ejecta.js.
 */

export const EJECTA_VERT = /* glsl */`
        attribute float aHeat;
        varying vec3 vGrain;
        varying vec3 vRockNormal;
        varying float vHeat;
        void main() {
          vHeat = aHeat;
          vGrain = position;
          vRockNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }
      `;

export const EJECTA_FRAG = /* glsl */`
        uniform vec3 uSun;
        uniform vec3 uSunColor;
        varying vec3 vGrain;
        varying vec3 vRockNormal;
        varying float vHeat;
        void main() {
          vec3 n = normalize(vRockNormal);
          float light = max(0.0, dot(n, mat3(viewMatrix) * uSun));
          float mineral = sin(vGrain.x * 8.4 + cos(vGrain.y * 9.1))
            * cos(vGrain.z * 9.6 - sin(vGrain.x * 12.0));
          float cracks = smoothstep(-0.26, 0.43, mineral + vHeat * 0.42);
          vec3 rock = (0.12 + light * min(uSunColor, vec3(3.0))) * vec3(0.029, 0.024, 0.022);
          vec3 hot = mix(vec3(0.74, 0.032, 0.002), vec3(3.2, 0.99, 0.11), vHeat);
          gl_FragColor = vec4(rock + hot * vHeat * (0.29 + cracks * 0.71), 1.0);
        }
      `;
