/** A single freshwater surface runs from the plunge pool into the tidal inlet. */
import * as THREE from 'three';
import { cloudNoise } from '../materials/CloudNoise.js';
import { G } from '../materials/GlobalUniforms.js';
import { makeRng } from '../utils/Noise.js';
import { smoothstep } from '../utils/MathX.js';
import { WORLD, RIVER_PATH, height } from './Heightfield.js';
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
    color: 0xffffff, roughness: 0.24, metalness: 0, normalMap: nrm,
    envMap: materials.env, envMapIntensity: 0.74,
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
        float impact = exp(-radius * 0.075);
        float current = smoothstep(30.0, 105.0, vWaterUv.y);
        vec2 flow = vec2(0.0, uTime * mix(0.32, 1.5, current));
        float eddy = texture2D(uChurn, (vWaterUv - flow) * 0.027).r;
        float shoal = exp(-max(vBedDepth, 0.0) * 0.44);
        vec3 bed = mix(vec3(0.075, 0.062, 0.042), vec3(0.095, 0.10, 0.072), eddy);
        diffuseColor.rgb = mix(vec3(0.014, 0.038, 0.039), bed, shoal);
        float froth = (impact + current * shoal * 0.6) * smoothstep(0.48, 0.78, eddy);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.54, 0.57, 0.54), min(0.86, froth));
      `)
      .replace('#include <normal_fragment_maps>', `
        vec2 a = texture2D(normalMap, (vPoolPos - flow.y * vec2(-0.35, 0.94)) * 0.040).rg * 2.0 - 1.0;
        vec2 b = texture2D(normalMap, (vPoolPos * 1.71 - vec2(-0.20, 0.68) * uTime) * 0.040).rg * 2.0 - 1.0;
        float phase = radius * 1.35 - uTime * 4.0;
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
  }

  _buildFalls() {
    const F = WORLD.falls;
    const g = new THREE.Group();
    g.name = 'Waterfall';

    const floor = WORLD.pool.y + 1.5;
    const top = Math.min(F.top, height(F.x + 115, F.z) - 5);
    const rows = 54, columns = 16;
    const pos = [], uv = [], idx = [];

    // Follow the upper rock face, then let the water fall free. Each vertical
    // strand starts on the actual cliff surface at that point across the lip.
    const cliff = (y, z) => {
      let lo = F.x - 95, hi = F.x + 115;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) * 0.5;
        if (height(mid, z) > y) hi = mid;
        else lo = mid;
      }
      return (lo + hi) * 0.5;
    };

    for (let j = 0; j <= columns; j++) {
      const u = j / columns;
      const side = u * 2 - 1;
      const startZ = F.z + side * 15;
      const lip = cliff(top, startZ);
      for (let i = 0; i <= rows; i++) {
        const t = i / rows;
        const y = top + (floor - top) * t;
        const z = startZ + side * 14 * t * t + 3.5 * t;
        const free = lip - 9 - 55 * Math.sqrt(t);
        const surface = cliff(y, z) - 3.4;
        const x = Math.min(free, surface) + 10 * Math.exp(-t * 65)
          + Math.sin(u * 27 + t * 11) * 1.7;
        if (j === columns / 2 && i === rows) this._impact = new THREE.Vector2(x, z);
        pos.push(x, y, z);
        uv.push(u, t);
      }
    }
    for (let j = 0; j < columns; j++) {
      for (let i = 0; i < rows; i++) {
        const a = j * (rows + 1) + i, b = a + rows + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: G.uTime, uSunColor: G.uSunColor, uNoise: { value: cloudNoise() } },
      vertexShader: /* glsl */`
        varying vec2 vFlow;
        void main() {
          vFlow = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        varying vec2 vFlow;
        uniform sampler2D uNoise;
        uniform vec3 uSunColor;
        uniform float uTime;
        void main() {
          float u = vFlow.x, v = vFlow.y;
          // The texture accelerates as it falls, with turbulent fine spray
          // peeling away from the heavier streams at the bottom.
          float travelled = sqrt(v + 0.035);
          float streak = texture2D(uNoise, vec2(u * 4.5, travelled * 0.96 - uTime * 0.52)).r;
          float churn = texture2D(uNoise, vec2(u * 1.2 + 0.3, travelled * 3.2 - uTime * 1.8)).r;
          float breakup = mix(streak, churn, 0.25 + v * 0.27);
          float edge = min(u, 1.0 - u);
          float width = smoothstep(0.025, 0.22, edge + (streak - 0.5) * 0.17);
          float foam = smoothstep(0.29, 0.81, breakup);
          float alpha = width * smoothstep(0.12, 0.68, breakup) * mix(0.87, 0.52, v);
          alpha *= 1.0 - smoothstep(0.86, 1.0, v);
          vec3 water = mix(vec3(0.028, 0.065, 0.073), vec3(0.58, 0.67, 0.72), foam);
          gl_FragColor = vec4(water * (0.38 + uSunColor * 0.62), alpha);
        }
      `,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    mat.forceSinglePass = true;
    g.add(new THREE.Mesh(geo, mat));
    return g;
  }

  /** Mist plume at the base of the falls — soft additive billboards. */
  _buildSpray(materials, settings) {
    const F = this._impact;
    const rng = makeRng(5721);
    const count = Math.round(settings.smokeCount * 0.35);
    const geo = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedMesh(
      geo,
      new THREE.MeshBasicMaterial({
        map: materials.T.smoke, transparent: true, depthWrite: false,
        blending: THREE.NormalBlending, opacity: 0.085, color: 0xb9c7ce, toneMapped: true,
      }),
      count,
    );
    inst.frustumCulled = false;
    inst.name = 'FallsMist';
    this._mist = inst;
    this._mistData = [];
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      this._mistData.push({
        x: F.x - rng() * 12,
        y: WORLD.pool.y,
        z: F.y + (rng() - 0.5) * 24,
        s: 8 + rng() * 15,
        vy: 1.3 + rng() * 2.0,
        life: rng(),
      });
      inst.setMatrixAt(i, m);
    }
    this.group.add(inst);
  }

  update(dt, camera) {
    // Billboard + advect the mist.
    if (!this._mist) return;
    const m = new THREE.Matrix4();
    const q = camera.quaternion;
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    for (let i = 0; i < this._mistData.length; i++) {
      const d = this._mistData[i];
      d.life = (d.life + dt * 0.16) % 1;
      const fade = Math.sin(d.life * Math.PI);
      const size = d.s * (0.6 + d.life);
      p.set(d.x - 14 * d.life, d.y + d.vy * 6 * d.life, d.z);
      s.setScalar(size * fade + 0.001);
      m.compose(p, q, s);
      this._mist.setMatrixAt(i, m);
    }
    this._mist.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}
