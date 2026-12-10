/**
 * GLSL for world/Water.js.
 */

export const MELT_SHARED = /* glsl */`
      varying vec2 vWaterUv;
      varying vec2 vPoolPos;
      varying float vBedDepth;
    `;

// Varyings shared by the meltwater vertex and fragment stages.
export const MELT_VERT_COMMON = '#include <common>\nattribute float aWaterDepth;\n' + MELT_SHARED;
export const MELT_SHARED_COMMON = '#include <common>\n' + MELT_SHARED;

export const MELT_BEGIN_VERTEX = /* glsl */`#include <begin_vertex>
        vWaterUv = uv;
        vPoolPos = position.xz;
        vBedDepth = aWaterDepth;
      `;

export const MELT_FRAG_COMMON = /* glsl */`
        uniform float uTime;
        uniform vec2 uImpact;
        uniform sampler2D uChurn;
      `;

export const MELT_COLOR = /* glsl */`#include <color_fragment>
        vec2 fromImpact = vPoolPos - uImpact;
        float radius = length(fromImpact);
        // The boil: a broad dome of churned white water around the plunge.
        float impact = exp(-length(fromImpact * vec2(0.68, 1.12)) * 0.052);
        float current = smoothstep(30.0, 105.0, vWaterUv.y);
        vec2 flow = vec2(0.0, uTime * mix(0.32, 1.5, current));
        float eddy = texture2D(uChurn, (vWaterUv - flow) * 0.027).r;
        float shoal = exp(-max(vBedDepth, 0.0) * 0.44);
        vec3 bed = mix(vec3(0.075, 0.062, 0.042), vec3(0.095, 0.10, 0.072), eddy);
        // Deep plunge pools are dark green-black, not swimming-pool teal.
        diffuseColor.rgb = mix(vec3(0.006, 0.018, 0.016), bed, shoal * 0.8);
        vec2 frothUv = vec2(fromImpact.x + uTime * 2.0, fromImpact.y + uTime * 0.28);
        float patches = texture2D(uChurn, frothUv * vec2(0.034, 0.065)).r;
        float outwash = exp(-max(-fromImpact.x, 0.0) * 0.061 - max(fromImpact.x, 0.0) * 0.24)
                      * exp(-abs(fromImpact.y) * 0.108);
        float froth = (impact * 0.95 + outwash * 0.82) * smoothstep(0.22, 0.70, patches) + smoothstep(0.55, 0.95, impact) * 0.6;
        froth += current * shoal * 0.6 * smoothstep(0.48, 0.78, eddy);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.54, 0.57, 0.54), min(0.86, froth));
        // Shallows: the bed shows through and the waterline is soft, with a
        // faint broken line of wet foam where the water laps the stones.
        float lap = texture2D(uChurn, vPoolPos * 0.09 + vec2(uTime * 0.03, 0.0)).r;
        float shore = smoothstep(-0.15, 0.55 + lap * 0.5, vBedDepth);
        float lapFoam = (1.0 - smoothstep(0.0, 0.5, vBedDepth)) * smoothstep(0.45, 0.8, lap) * shore;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.48, 0.50, 0.48), lapFoam * 0.5);
        diffuseColor.a = shore * mix(0.55, 0.97, smoothstep(0.3, 3.0, vBedDepth)) + froth * 0.3;
        diffuseColor.a = clamp(diffuseColor.a, 0.0, 1.0);
      `;

export const MELT_NORMAL = /* glsl */`
        vec2 a = texture2D(normalMap, (vPoolPos - flow.y * vec2(-0.35, 0.94)) * 0.040).rg * 2.0 - 1.0;
        vec2 b = texture2D(normalMap, (vPoolPos * 1.71 - vec2(-0.20, 0.68) * uTime) * 0.040).rg * 2.0 - 1.0;
        float phase = radius * 1.15 - uTime * 4.1 + patches * 2.1;
        float resolving = 1.0 - smoothstep(0.5, 3.0, fwidth(phase));
        vec2 rings = fromImpact / max(radius, 0.01) * cos(phase) * resolving * impact * 0.21;
        vec2 ripple = (a + b * 0.45) * (0.12 + 0.16 * current) + rings;
        normal = normalize(normal + mat3(viewMatrix) * vec3(ripple.x, 0.0, ripple.y));
      `;

export const FALLS_VERT = /* glsl */`
        attribute float aDrop;
        varying vec2 vFlow;
        varying vec3 vNormal;
        varying vec3 vView;
        varying float vDrop;
        uniform float uTime;
        void main() {
          vFlow = uv;
          vDrop = aDrop;
          vNormal = normalize(normalMatrix * normal);
          // The free-falling curtain is never still: it sways and billows,
          // more the further it has fallen.
          vec3 pos = position;
          float sway = aDrop * aDrop;
          pos.x += (sin(uTime * 1.3 + aDrop * 9.0 + uv.x * 5.0) * 1.1
                  + sin(uTime * 2.9 - aDrop * 17.0 + uv.x * 13.0) * 0.45) * sway;
          pos.z += sin(uTime * 0.9 + aDrop * 6.0) * 1.4 * sway;
          vec4 point = modelViewMatrix * vec4(pos, 1.0);
          vView = -point.xyz;
          gl_Position = projectionMatrix * point;
        }
      `;

export const FALLS_FRAG = /* glsl */`
        varying vec2 vFlow;
        varying vec3 vNormal;
        varying vec3 vView;
        varying float vDrop;
        uniform sampler2D uNoise;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform vec3 uAir;
        uniform float uTime;

        float n(vec2 p) { return texture2D(uNoise, p).r; }

        /*
         * Falling water is not a sheet of blue. Over the lip it is a dark,
         * glassy tongue; within a few metres it entrains air and turns white;
         * then it tears into separate curtains ("horsetails") with rock
         * showing between them, its edges fraying into spray, and near the
         * pool it is more mist than water. Streaks stretch as it accelerates.
         */
        void main() {
          float u = vFlow.x;
          float t = vDrop;
          float falling = smoothstep(0.0, 0.04, t);
          // vFlow.y is seconds of travel; scrolling it at real speed makes
          // the water visibly race downward instead of sliding as a sheet.
          float flow = vFlow.y - uTime * 1.6;
          float stretch = mix(1.0, 0.35, t);

          // Water leaves the lip in a few big columns, which break into
          // fast-falling clumps ("packets") and finer streaks within them.
          float columns = n(vec2(u * 2.3 + 0.31, flow * 0.11));
          float packets = n(vec2(u * 4.1 + 0.17 + columns * 0.4, flow * 0.55 * stretch + 0.3));
          float streak = n(vec2(u * 11.0 + packets * 0.9, flow * stretch * 1.1));
          float fine = n(vec2(u * 31.0 + streak * 0.9, flow * stretch * 2.9 + 0.5));

          float aerated = smoothstep(0.01, 0.22, t);
          float body = columns * 0.38 + packets * 0.42 + streak * 0.20;
          float gaps = mix(0.05, 0.50, smoothstep(0.08, 0.75, t));
          float curtain = smoothstep(gaps - 0.10, gaps + 0.22, body);

          // Ragged edges that fray more the further the water has fallen.
          float edgeWidth = mix(0.08, 0.38, t);
          float across = 1.0 - abs(2.0 * u - 1.0);
          float ragged = (packets - 0.5) * 1.3 + (fine - 0.5) * 0.7;
          float edge = smoothstep(0.0, edgeWidth, across + ragged * edgeWidth);

          float alpha = edge * mix(0.85, curtain, falling);
          alpha *= mix(0.55, 1.0, smoothstep(0.25, 0.75, fine));
          // Spray between the packets: a soft, uneven veil, not a solid sheet.
          float veil = edge * falling * smoothstep(0.05, 0.5, t) * (0.10 + 0.22 * fine * packets);
          alpha = max(alpha, veil);
          alpha *= 1.0 - smoothstep(0.80, 1.0, t) * 0.75;
          alpha *= smoothstep(-10.8, -8.45, vFlow.y);
          vec3 view = normalize(vView);
          vec3 normal = normalize(vNormal);
          if (!gl_FrontFacing) normal = -normal;
          vec3 sun = normalize(mat3(viewMatrix) * uSunDir);
          vec3 sunColor = min(uSunColor, vec3(2.2));
          vec3 ambient = uAir * 2.1 + vec3(0.03, 0.04, 0.05);

          // Foam scatters light through itself: wrapped diffuse, and a bright
          // forward-scatter rim when the sun is behind the falls.
          float wrap = clamp((dot(normal, sun) + 0.65) / 1.65, 0.0, 1.0);
          float backlit = pow(clamp(dot(-view, sun), 0.0, 1.0), 5.0);
          float foam = clamp(mix(0.10, 1.0, aerated) * (0.50 + 0.50 * packets) + (fine - 0.5) * 0.35, 0.0, 1.0);
          vec3 foamColor = vec3(0.90, 0.94, 0.95) * (ambient + sunColor * (wrap * 0.46 + backlit * 0.42));

          float fresnel = 0.03 + 0.55 * pow(1.0 - max(dot(view, normal), 0.0), 5.0);
          vec3 glass = vec3(0.020, 0.040, 0.038) * (ambient * 2.0 + sunColor * 0.2)
                     + ambient * 1.9 * fresnel
                     + sunColor * pow(max(dot(normal, normalize(sun + view)), 0.0), 70.0) * 0.7;

          vec3 color = mix(glass, foamColor, foam);
          // Thin, torn water lets the dark rock behind show through.
          color *= mix(0.62, 1.0, curtain) * mix(0.82, 1.08, fine);
          gl_FragColor = vec4(color, alpha * mix(0.80, 1.0, foam));
        }
      `;

export const SPRAY_COLOR = /* glsl */`#include <color_fragment>
          diffuseColor.rgb *= uSprayAir * 1.9 + min(uSprayLight, vec3(2.6)) * 0.36;
        `;

export const SHEATH_COLOR = /* glsl */`#include <color_fragment>
          diffuseColor.rgb *= uSprayAir * 1.9 + min(uSprayLight, vec3(2.6)) * 0.40;
        `;

// Lighting inputs for the spray and sheath billboards.
export const SPRAY_UNIFORMS = '#include <common>\nuniform vec3 uSprayLight;\nuniform vec3 uSprayAir;';
