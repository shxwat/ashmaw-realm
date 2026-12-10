/** A single freshwater surface runs from the plunge pool into the tidal inlet. */
import * as THREE from 'three';
import { cloudNoise } from '../materials/CloudNoise.js';
import { G } from '../materials/GlobalUniforms.js';
import { makeRng } from '../utils/Noise.js';
import { smoothstep } from '../utils/MathX.js';
import { WORLD, RIVER_PATH, height, fallsFeeder } from './Heightfield.js';
import { FIELD } from '../render/HeightBake.js';

/** Across each section the water has one elevation. Extend it just under the
 * banks for a continuous shoreline and end the outlet under the tidal surface. */
function freshWaterGeometry() {
  const pool = WORLD.pool;
  const dir = new THREE.Vector2(
    RIVER_PATH[1][0] - pool.x, RIVER_PATH[1][1] - pool.z,
  ).normalize();
  const start = -pool.radius * 1.4, end = pool.radius * 1.8;
  const columns = 14, rows = Math.ceil((end - start) / 3);
  const pos = [], uv = [], depth = [], idx = [];
  let previousWidth = 0;
  for (let j = 0; j <= rows; j++) {
    const along = start + (end - start) * j / rows;
    const y = THREE.MathUtils.lerp(pool.y, FIELD.seaLevel - 1.3, smoothstep(48, 111, along));
    const cx = pool.x + along * dir.x, cz = pool.z + along * dir.y;
    const bank = side => {
      for (let d = 0; d < pool.radius * 1.65; d += 2) {
        if (height(cx + side * dir.y * d, cz - side * dir.x * d) > y + 0.8) return d;
      }
      return pool.radius * 1.65;
    };
    const left = bank(-1), right = bank(1);
    for (let i = 0; i <= columns; i++) {
      const across = (left + right) * i / columns - left;
      const x = cx + dir.y * across, z = cz - dir.x * across;
      pos.push(x, y, z);
      uv.push(across, along);
      depth.push(y - height(x, z));
      if (j && i) {
        const a = j * (columns + 1) + i, b = a - columns - 1;
        if (previousWidth > 0) idx.push(b - 1, a - 1, b);
        if (left + right > 0) idx.push(b, a - 1, a);
      }
    }
    previousWidth = left + right;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aWaterDepth', new THREE.Float32BufferAttribute(depth, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function freshWaterMaterial(materials, impact) {
  const nrm = materials.T.waterNormal;
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.12, metalness: 0, normalMap: nrm,
    envMap: materials.env, envMapIntensity: 0.9,
    // The edge thins out over the bank instead of ending as a cut-out sheet.
    transparent: true,
  });
  mat.name = 'Meltwater';
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      uTime: G.uTime, uImpact: { value: impact }, uChurn: { value: cloudNoise() },
    });
    const common = `
      varying vec2 vWaterUv;
      varying vec2 vPoolPos;
      varying float vBedDepth;
    `;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWaterDepth;\n' + common)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vWaterUv = uv;
        vPoolPos = position.xz;
        vBedDepth = aWaterDepth;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + common + `
        uniform float uTime;
        uniform vec2 uImpact;
        uniform sampler2D uChurn;
      `)
      .replace('#include <color_fragment>', `#include <color_fragment>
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
      `)
      .replace('#include <normal_fragment_maps>', `
        vec2 a = texture2D(normalMap, (vPoolPos - flow.y * vec2(-0.35, 0.94)) * 0.040).rg * 2.0 - 1.0;
        vec2 b = texture2D(normalMap, (vPoolPos * 1.71 - vec2(-0.20, 0.68) * uTime) * 0.040).rg * 2.0 - 1.0;
        float phase = radius * 1.15 - uTime * 4.1 + patches * 2.1;
        float resolving = 1.0 - smoothstep(0.5, 3.0, fwidth(phase));
        vec2 rings = fromImpact / max(radius, 0.01) * cos(phase) * resolving * impact * 0.21;
        vec2 ripple = (a + b * 0.45) * (0.12 + 0.16 * current) + rings;
        normal = normalize(normal + mat3(viewMatrix) * vec3(ripple.x, 0.0, ripple.y));
      `);
  };
  mat.customProgramCacheKey = () => 'meltwater';
  return mat;
}

export class Water {
  constructor(materials, settings) {
    this.group = new THREE.Group();
    this.group.name = 'Water';
    this.materials = [];

    const falls = this._buildFalls();
    const mat = freshWaterMaterial(materials, this._impact);
    const water = new THREE.Mesh(freshWaterGeometry(), mat);
    water.name = 'PlungePoolAndOutlet';
    water.receiveShadow = true;
    this.materials.push(mat);
    this.group.add(water, falls);
    this._buildSpray(materials, settings);
    this._buildSheath(materials, settings);
  }

  _buildFalls() {
    const F = WORLD.falls;
    const g = new THREE.Group();
    g.name = 'Waterfall';

    const lip = fallsFeeder(F.lip);
    const gravity = 9.81;
    const exitSpeed = 22.2;
    const initialFallSpeed = exitSpeed * 0.36;
    const floor = WORLD.pool.y - 0.8;
    const fallTime = (Math.sqrt(initialFallSpeed ** 2 + 2 * gravity * (lip.y - floor)) - initialFallSpeed) / gravity;
    const downstream = 2.45;
    const leadRows = 30, dropRows = 68, columns = 24;
    const rows = leadRows + dropRows;
    const pos = [], uv = [], drop = [], idx = [];
    this._impact = new THREE.Vector2(F.lip - exitSpeed * fallTime, lip.z + downstream * fallTime);
    this._fall = { lipX: F.lip, lipY: lip.y, lipZ: lip.z, width: lip.width, exitSpeed, initialFallSpeed, gravity, fallTime, downstream };

    for (let i = 0; i <= rows; i++) {
      const t = Math.max(0, (i - leadRows) / dropRows);
      const elapsed = t * fallTime;
      const falling = i > leadRows;
      const x = falling ? F.lip - exitSpeed * elapsed : THREE.MathUtils.lerp(F.source, F.lip, i / leadRows);
      const feed = fallsFeeder(x);
      const center = falling ? lip.z + downstream * elapsed + 0.85 * Math.sin(t * 7) * t : feed.z;
      const y = falling ? lip.y - initialFallSpeed * elapsed - 0.5 * gravity * elapsed * elapsed : feed.y;
      const span = falling ? lip.width - 2.0 * smoothstep(0, 0.23, t) + 6.2 * t * t : feed.width;
      const travel = falling ? elapsed : -(x - F.lip) * (0.048 + 0.0012 * (x - F.lip));
      for (let j = 0; j <= columns; j++) {
        const u = j / columns;
        const side = u * 2 - 1;
        const turbulence = Math.sin(u * 22 + t * 6.4) * 0.53 + Math.sin(u * 31 - t * 11) * 0.19;
        const curl = (side * side * 1.42 + turbulence) * smoothstep(0, 0.27, t);
        pos.push(x + curl, y + turbulence * (falling ? 0.53 * t : 0.21), center + side * span);
        uv.push(u, travel);
        drop.push(t);
        if (j && i) {
          const a = i * (columns + 1) + j, b = a - columns - 1;
          idx.push(b - 1, b, a - 1, b, a, a - 1);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aDrop', new THREE.Float32BufferAttribute(drop, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: G.uTime, uSunColor: G.uSunColor, uSunDir: G.uSunDir, uNoise: { value: cloudNoise() },
        uAir: G.uFogColor,
      },
      vertexShader: /* glsl */`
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
      `,
      fragmentShader: /* glsl */`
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
      `,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    mat.forceSinglePass = true;
    const sheet = new THREE.Mesh(geo, mat);
    sheet.name = 'MountainWater';
    g.add(sheet);
    return g;
  }

  /** Water hitting the pool throws a low sheet of spray down the outflow. */
  _buildSpray(materials, settings) {
    const F = this._impact;
    const rng = makeRng(5721);
    // A real plunge pool is wrapped in its own weather: a boiling cloud of
    // spray at the impact that billows up the face, rolls outward and drifts
    // downstream, thinning as it goes.
    const count = Math.max(90, Math.round(settings.smokeCount * 0.6));
    const geo = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedMesh(
      geo,
      new THREE.MeshBasicMaterial({
        map: materials.T.smoke, transparent: true, depthWrite: false,
        blending: THREE.NormalBlending, opacity: 0.16, color: 0xe4eef0, toneMapped: true,
      }),
      count,
    );
    inst.material.onBeforeCompile = shader => {
      shader.uniforms.uSprayLight = G.uSunColor;
      shader.uniforms.uSprayAir = G.uFogColor;
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
        '#include <common>\nuniform vec3 uSprayLight;\nuniform vec3 uSprayAir;').replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= uSprayAir * 1.9 + min(uSprayLight, vec3(2.6)) * 0.36;
        `);
    };
    inst.frustumCulled = false;
    inst.name = 'FallsMist';
    inst.renderOrder = 2;
    this._mist = inst;
    this._mistData = [];
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      const boil = i < count * 0.62;
      const a = rng() * Math.PI * 2;
      this._mistData.push({
        x: F.x + Math.cos(a) * rng() * 6,
        y: WORLD.pool.y + 0.5 + rng() * 3,
        z: F.y + Math.sin(a) * rng() * 9,
        s: boil ? 7 + rng() * 16 : 14 + rng() * 26,
        // boil: up the face and outward; veil: low and downstream
        vx: boil ? Math.cos(a) * (4 + rng() * 9) + 3 : 16 + rng() * 26,
        vy: boil ? 10 + rng() * 32 : 1 + rng() * 6,
        vz: boil ? Math.sin(a) * (4 + rng() * 9) : (rng() - 0.5) * 22,
        rate: boil ? 0.22 + rng() * 0.3 : 0.08 + rng() * 0.1,
        life: rng(),
        spin: (rng() - 0.5) * 0.6,
      });
      inst.setMatrixAt(i, m);
    }
    this.group.add(inst);
  }

  /**
   * Spray torn off the falling curtain. Puffs ride the same ballistic path
   * as the water, drift out from it and swell as they fall, so the fall has
   * a soft, moving volume around it instead of a hard edge.
   */
  _buildSheath(materials, settings) {
    const rng = makeRng(9133);
    const count = Math.min(220, Math.max(150, Math.round(settings.smokeCount * 0.9)));
    const inst = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: materials.T.smoke, transparent: true, depthWrite: false,
        opacity: 0.05, color: 0xeef4f5, toneMapped: true,
      }),
      count,
    );
    inst.material.onBeforeCompile = shader => {
      shader.uniforms.uSprayLight = G.uSunColor;
      shader.uniforms.uSprayAir = G.uFogColor;
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
        '#include <common>\nuniform vec3 uSprayLight;\nuniform vec3 uSprayAir;').replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= uSprayAir * 1.9 + min(uSprayLight, vec3(2.6)) * 0.40;
        `);
    };
    inst.frustumCulled = false;
    inst.name = 'FallsSheath';
    inst.renderOrder = 2;
    this._sheath = inst;
    this._sheathData = Array.from({ length: count }, () => ({
      k: rng(), rate: 0.16 + rng() * 0.12,
      side: rng() * 2 - 1, out: rng(), spin: (rng() - 0.5) * 0.8, s: 0.6 + rng() * 0.8,
    }));
    this.group.add(inst);
  }

  _updateSheath(dt, camera) {
    const F = this._fall;
    if (!this._sheath || !F) return;
    const m = this._m, q = this._q, roll = this._roll, s = this._s, p = this._p, fwd = this._fwd;
    const t = G.uTime.value;
    for (let i = 0; i < this._sheathData.length; i++) {
      const d = this._sheathData[i];
      d.k = (d.k + dt * d.rate) % 1;
      const k = d.k;
      const e = k * F.fallTime;
      const y = F.lipY - F.initialFallSpeed * e - 0.5 * F.gravity * e * e;
      const span = F.width + 6.2 * k * k;
      const drift = (1 + 8 * k * k) * d.out;
      p.set(
        F.lipX - F.exitSpeed * e - drift,
        y,
        F.lipZ + F.downstream * e + d.side * (span + drift * 0.6),
      );
      const fade = smoothstep(0.08, 0.3, k) * (1 - smoothstep(0.85, 1, k));
      s.setScalar((7 + 30 * k) * d.s * fade + 0.001);
      roll.setFromAxisAngle(fwd, d.spin * t + i);
      q.copy(camera.quaternion).multiply(roll);
      m.compose(p, q, s);
      this._sheath.setMatrixAt(i, m);
    }
    this._sheath.instanceMatrix.needsUpdate = true;
  }

  update(dt, camera) {
    // Billboard + advect the mist.
    if (!this._mist) return;
    const m = this._m ??= new THREE.Matrix4();
    const q = this._q ??= new THREE.Quaternion();
    const roll = this._roll ??= new THREE.Quaternion();
    const s = this._s ??= new THREE.Vector3();
    const p = this._p ??= new THREE.Vector3();
    const fwd = this._fwd ??= new THREE.Vector3(0, 0, 1);
    const t = G.uTime.value;
    for (let i = 0; i < this._mistData.length; i++) {
      const d = this._mistData[i];
      d.life = (d.life + dt * d.rate) % 1;
      const k = d.life;
      // Ease out: spray bursts fast and slows as it mixes with the air.
      const ease = 1 - (1 - k) * (1 - k);
      const fade = Math.sin(k * Math.PI) * (1 - k * 0.35);
      const size = d.s * (0.45 + 1.4 * ease);
      p.set(d.x - d.vx * ease, d.y + d.vy * ease, d.z + d.vz * ease);
      s.setScalar(size * fade + 0.001);
      roll.setFromAxisAngle(fwd, d.spin * t + i);
      q.copy(camera.quaternion).multiply(roll);
      m.compose(p, q, s);
      this._mist.setMatrixAt(i, m);
    }
    this._mist.instanceMatrix.needsUpdate = true;
    this._updateSheath(dt, camera);
  }

  dispose() {
    this.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}
