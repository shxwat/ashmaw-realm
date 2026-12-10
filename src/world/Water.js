/** A single freshwater surface runs from the plunge pool into the tidal inlet. */
import * as THREE from 'three';
import { cloudNoise } from '../materials/CloudNoise.js';
import { G } from '../materials/GlobalUniforms.js';
import { makeRng } from '../utils/Noise.js';
import { smoothstep } from '../utils/MathX.js';
import { WORLD, RIVER_PATH, height, fallsFeeder } from './Heightfield.js';
import { FIELD } from '../render/HeightBake.js';
import { MELT_VERT_COMMON, MELT_SHARED_COMMON, SPRAY_UNIFORMS, MELT_BEGIN_VERTEX, MELT_FRAG_COMMON, MELT_COLOR, MELT_NORMAL, FALLS_VERT, FALLS_FRAG, SPRAY_COLOR, SHEATH_COLOR } from '../shaders/world/water.glsl.js';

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
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', MELT_VERT_COMMON)
      .replace('#include <begin_vertex>', MELT_BEGIN_VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', MELT_SHARED_COMMON + MELT_FRAG_COMMON)
      .replace('#include <color_fragment>', MELT_COLOR)
      .replace('#include <normal_fragment_maps>', MELT_NORMAL);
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
      vertexShader: FALLS_VERT,
      fragmentShader: FALLS_FRAG,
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
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', SPRAY_UNIFORMS).replace('#include <color_fragment>', SPRAY_COLOR);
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
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', SPRAY_UNIFORMS).replace('#include <color_fragment>', SHEATH_COLOR);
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
