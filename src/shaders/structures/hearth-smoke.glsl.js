/**
 * GLSL for structures/Village.js.
 */

export const HEARTH_SMOKE_VERT = /* glsl */`
        attribute float aSeed, aSlice;
        varying float vFade, vAngle, vAge, vSeed, vBack;
        uniform float uTime, uWindStrength, uPixelHeight;
        uniform vec2 uWindDir;
        uniform vec3 uLightDir;
        void main() {
          float age = fract(uTime / (16.0 + 7.0 * aSeed) + aSeed + aSlice);
          float gust = sin(uTime * 0.31 + aSeed * 20.0 - age * 4.0) + 0.5 * sin(uTime * 0.83 + aSeed * 7.0);
          vec3 p = position;
          // Buoyant rise that slows as the smoke cools and mixes.
          p.y += (1.0 - exp(-age * 3.2)) * (9.0 + 4.0 * aSeed) + age * (7.0 + 5.0 * aSeed);
          // Bent over and carried downwind, further the older it is.
          float carry = age * (10.0 + 8.0 * aSeed + 2.5 * gust) + age * age * 22.0;
          p.xz += uWindDir * carry * uWindStrength;
          // Meander across the wind: eddies shed by the roof.
          p.xz += vec2(-uWindDir.y, uWindDir.x) * (sin(age * 6.0 + aSeed * 47.0 + uTime * 0.2) * (0.6 + age * 3.5) + gust * age * 1.6);
          vFade = smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.45, 1.0, age));
          vAngle = aSlice * 31.0 + age * (0.8 + aSeed);
          vAge = age;
          vSeed = aSeed + aSlice * 2.3;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vec3 toCam = normalize(-mv.xyz);
          vBack = max(0.0, dot(-toCam, normalize(mat3(viewMatrix) * uLightDir)));
          gl_Position = projectionMatrix * mv;
          float diameter = 1.2 + 13.0 * pow(age, 0.8);
          gl_PointSize = clamp(diameter * uPixelHeight * 0.5 * projectionMatrix[1][1] / max(-mv.z, 1.0), 1.0, 380.0);
        }`;

export const HEARTH_SMOKE_FRAG = /* glsl */`
        varying float vFade, vAngle, vAge, vSeed, vBack;
        uniform vec3 uLightDir, uLightColor, uAir;
        uniform float uNight;
        uniform sampler2D uSprite;
        uniform sampler2D uNoise;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float c = cos(vAngle), s = sin(vAngle);
          vec2 uv = mat2(c, -s, s, c) * p + 0.5;
          float shear = texture2D(uNoise, uv * 0.79 + vSeed).r - 0.5;
          vec2 torn = uv + vec2(shear * 0.32, -shear * 0.22) * (0.35 + vAge);
          float density = texture2D(uSprite, torn).a;
          float grain = texture2D(uNoise, torn * 1.65 + vSeed * 0.76).r;
          float silhouette = 1.0 - smoothstep(0.24, 0.50, length(p));
          // Dense at the chimney, thinning as it spreads.
          float thickness = mix(0.36, 0.08, smoothstep(0.0, 0.8, vAge));
          float alpha = density * silhouette * smoothstep(0.16, 0.66, grain) * vFade * thickness;
          if (alpha < 0.002) discard;
          vec3 light = normalize(mat3(viewMatrix) * uLightDir);
          vec3 normal = normalize(vec3(p.x * 2.4, -p.y * 2.4, 0.48 + grain * 0.55));
          float wrap = clamp((dot(normal, light) + 0.5) / 1.5, 0.0, 1.0);
          vec3 sun = min(uLightColor, vec3(2.4));
          // Fine smoke scatters blue to the side; thin edges glow toward the sun.
          vec3 ambient = uAir * vec3(1.35, 1.42, 1.55);
          // Wood smoke: grey, a touch warm and dense at the flue, bluer as it thins.
          vec3 smoke = mix(vec3(0.36, 0.37, 0.40), vec3(0.27, 0.25, 0.23), smoothstep(0.0, 0.25, 0.25 - vAge));
          vec3 col = smoke * (ambient + sun * wrap * 0.22);
          col += sun * pow(vBack, 6.0) * (1.0 - density * 0.7) * 0.55;
          col = mix(col, col * vec3(0.30, 0.34, 0.42), uNight * 0.6);
          gl_FragColor = vec4(col, alpha);
        }`;
