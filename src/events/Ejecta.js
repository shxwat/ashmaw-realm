/** Incandescent blocks thrown from the vent, rendered in one instanced mesh. */
import * as THREE from 'three';
import { height } from '../world/Heightfield.js';
import { makeRng } from '../utils/Noise.js';

const GRAVITY = 12.2;
const DRAG = 0.052;

export class Ejecta {
  constructor(realm, quality) {
    this.vent = realm.vent;
    this.rng = makeRng(3071);
    const count = quality === 'low' ? 100 : 186;
    this.blocks = Array.from({ length: count }, () => ({ age: -1 }));
    this.heat = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    this.heat.setUsage(THREE.DynamicDrawUsage);
    const geo = new THREE.IcosahedronGeometry(1, 0);
    geo.setAttribute('aHeat', this.heat);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uSun: realm.U.uSunDir, uSunColor: realm.U.uSunColHigh },
      vertexShader: /* glsl */`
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
      `,
      fragmentShader: /* glsl */`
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
      `,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.name = 'VolcanicEjecta';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.pending = false;
    this.pose = new THREE.Object3D();
  }

  emit(power) {
    const r = this.rng;
    let remaining = Math.round(this.blocks.length * (0.14 + 0.31 * power));
    this.pending = true;
    for (const b of this.blocks) {
      if (!remaining) break;
      if (b.age >= 0) continue;
      const angle = r() * Math.PI * 2;
      const spread = 6 + Math.pow(r(), 0.8) * (33 + 9 * power);
      const offset = 5 + r() * 21;
      const hot = r();
      b.age = 0;
      b.hit = -1;
      b.x = this.vent.x + offset * Math.cos(angle);
      b.z = this.vent.z + offset * Math.sin(angle);
      b.y = this.vent.y + 3 + r() * 12;
      b.vx = Math.cos(angle) * spread;
      b.vz = Math.sin(angle) * spread;
      b.vy = 54 + r() * (34 + 25 * power);
      b.size = 0.9 + 4.7 * Math.pow(r(), 2.3);
      b.spin = 0.6 + r() * 2.0;
      b.heat = hot < 0.23 ? 0.15 + hot : 0.82 + hot * 0.18;
      b.cool = 0.082 + r() * 0.14;
      remaining--;
    }
  }

  update(dt) {
    if (!this.pending) return;
    const pose = this.pose;
    let count = 0;
    for (const b of this.blocks) {
      if (b.age < 0) continue;
      b.age += dt;
      const t = b.age;
      if (t > 26 || (b.hit >= 0 && t - b.hit > 5.2)) {
        b.age = -1;
        continue;
      }
      if (b.hit < 0) {
        const flight = (1 - Math.exp(-DRAG * t)) / DRAG;
        b.px = b.x + b.vx * flight;
        b.py = b.y + b.vy * t - 0.5 * GRAVITY * t * t;
        b.pz = b.z + b.vz * flight;
        // Only test collision when there can be rock below the fragment.
        if (t > 0.23 && b.py < this.vent.y + 150) {
          const ground = Math.max(2, height(b.px, b.pz)) + b.size * 0.41;
          if (b.py < ground) {
            b.py = ground;
            b.hit = t;
          }
        }
      }
      const spin = b.spin * (b.hit < 0 ? t : b.hit);
      pose.position.set(b.px, b.py, b.pz);
      pose.rotation.set(spin, spin * 0.64 + b.z * 0.039, spin * 0.72 + b.x * 0.047);
      pose.scale.set(b.size, b.size * 0.72, b.size * 0.84);
      pose.updateMatrix();
      this.mesh.setMatrixAt(count, pose.matrix);
      const cooling = t * b.cool + (b.hit < 0 ? 0 : (t - b.hit) * 0.24);
      this.heat.setX(count, b.heat * Math.exp(-cooling));
      count++;
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    this.pending = this.mesh.visible;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.heat.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
