import * as THREE from 'three';
import { G } from '../materials/GlobalUniforms.js';
import { bus, EV } from '../core/EventBus.js';
import { height } from '../world/Heightfield.js';
import { smoothstep, TAU } from '../utils/MathX.js';

const JET_SPEED = 165;
const SPARK_LIFE = 1.85;

// Only embers are geometry. The realm shades the flame and soot as a
// continuous volume, using the dragon's current mouth position and direction.
const sparkVert = /* glsl */`
attribute vec3 aVelocity;
attribute float aBirth;
attribute float aSeed;
uniform float uTime;
varying float vLife;
varying float vSeed;

void main() {
  float age = max(0.0, uTime - aBirth);
  float duration = mix(0.62, ${SPARK_LIFE.toFixed(2)}, aSeed);
  vLife = age / duration;
  vSeed = aSeed;
  if (vLife >= 1.0) {
    gl_Position = vec4(2.0, 0.0, 0.0, 1.0);
    gl_PointSize = 1.0;
    return;
  }
  float drag = (1.0 - exp(-age * 1.22)) / 1.22;
  vec3 p = position + aVelocity * drag - vec3(0.0, 4.9 * age * age, 0.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp((155.0 + 380.0 * aSeed) / max(-mv.z, 1.0), 1.0, 5.0);
}`;

const sparkFrag = /* glsl */`
precision highp float;
uniform float uTime;
varying float vLife;
varying float vSeed;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float edge = 1.0 - smoothstep(0.08, 0.5, length(uv));
  float cooling = 1.0 - smoothstep(0.09, 1.0, vLife);
  float shimmer = 0.78 + 0.22 * sin(uTime * (13.0 + 17.0 * vSeed) + vSeed * 97.0);
  vec3 col = mix(vec3(1.6, 0.12, 0.015), vec3(3.9, 1.58, 0.36), cooling);
  gl_FragColor = vec4(col, edge * edge * cooling * shimmer * 0.72);
}`;

export class FireBreath {
  constructor(settings) {
    this.group = new THREE.Group();
    this.group.name = 'FireBreath';
    this.group.visible = false;

    this.active = 0;
    this.age = 0;
    this.duration = 0;
    this.origin = new THREE.Vector3();
    this.dir = new THREE.Vector3(0, 0, -1);
    this.length = 150;
    this.reach = 0;
    this.cut = 0;
    this._hit = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._mid = new THREE.Vector3();

    const geometry = new THREE.BufferGeometry();
    const count = settings.sparkCount;
    const seeds = Float32Array.from({ length: count }, () => Math.random());
    this._spawn = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this._velocity = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this._birth = new THREE.BufferAttribute(new Float32Array(count).fill(-100), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this._spawn);
    geometry.setAttribute('aVelocity', this._velocity);
    geometry.setAttribute('aBirth', this._birth);
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this._sparkRate = Math.min(108, count / SPARK_LIFE);
    this._sparkIndex = 0;
    this._sparkCarry = 0;
    const material = new THREE.ShaderMaterial({
      vertexShader: sparkVert, fragmentShader: sparkFrag,
      uniforms: { uTime: G.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(geometry, material);
    this.sparks.frustumCulled = false;

    this.mouthLight = new THREE.PointLight(0xffb257, 0, 220, 2);
    this.jetLight = new THREE.PointLight(0xff7a28, 0, 340, 2);
    this.impactLight = new THREE.PointLight(0xff5a18, 0, 300, 2);
    this.group.add(this.sparks);
    // The lights stay in the scene permanently at zero intensity. Three bakes
    // the light count into every lit shader, so adding them only while the
    // dragon breathes recompiled every material on the first breath and froze
    // the frame for a few hundred milliseconds.
    this.lights = new THREE.Group();
    this.lights.name = 'FireBreathLights';
    this.lights.add(this.mouthLight, this.jetLight, this.impactLight);
  }

  _darken() {
    this.mouthLight.intensity = this.jetLight.intensity = this.impactLight.intensity = 0;
  }

  ignite({ origin, dir, duration = 3.4, length = 165 }) {
    this.group.visible = true;
    this.age = 0;
    this.active = 0;
    this.duration = duration;
    this.reach = 0;
    this.cut = -duration * JET_SPEED;
    this.length = length;
    this.origin.copy(origin);
    this.dir.copy(dir).normalize();
    this._sparkCarry = 0;
    this._hitCooldown = 0;

    bus.emit(EV.DRAGON_FIRE, { origin: origin.clone(), dir: dir.clone(), duration });
    bus.emit(EV.SHAKE, { amplitude: 0.18, duration: 0.38, frequency: 14 });
  }

  _emitSparks(dt) {
    // Keep the same rate at different framerates and leave each ember behind
    // in world space even as the dragon turns or closes its jaws.
    this._sparkCarry += dt * this.active * this._sparkRate;
    const count = Math.floor(this._sparkCarry);
    if (!count) return;
    this._sparkCarry -= count;

    const right = this._right.set(0, 1, 0);
    if (Math.abs(this.dir.y) > 0.95) right.set(1, 0, 0);
    right.cross(this.dir).normalize();
    const up = this._up.crossVectors(this.dir, right);
    const point = this._mid;
    for (let n = 0; n < count; n++) {
      const i = this._sparkIndex++ % this._birth.count;
      const angle = Math.random() * TAU;
      const spread = 8 + Math.random() * 31;
      point.copy(this.origin).addScaledVector(this.dir, 5 + Math.random() * 8);
      this._spawn.setXYZ(i, point.x, point.y, point.z);
      point.copy(this.dir).multiplyScalar(82 + Math.random() * 76)
        .addScaledVector(right, Math.cos(angle) * spread)
        .addScaledVector(up, Math.sin(angle) * spread);
      this._velocity.setXYZ(i, point.x, point.y, point.z);
      this._birth.setX(i, G.uTime.value - dt * (1 - (n + 0.5) / count));
    }
    this._spawn.needsUpdate = this._velocity.needsUpdate = this._birth.needsUpdate = true;
  }

  update(dt) {
    if (!this.group.visible) return;
    this.age += dt;
    this.reach = Math.min(this.length, this.age * JET_SPEED);
    this.cut = (this.age - this.duration) * JET_SPEED;

    const attack = smoothstep(0, 0.18, this.age);
    const exhaust = 1 - smoothstep(this.duration + 0.12, this.duration + 1.14, this.age);
    this.active = attack * exhaust;
    if (this.age > this.duration + SPARK_LIFE) {
      this.group.visible = false;
      this._darken();
      G.uFireIntensity.value = 0;
      return;
    }
    // New embers stop when the jet stops feeding. Older ones cool in flight.
    if (this.cut < 0) this._emitSparks(dt);

    const hit = this.active > 0.001 && this._raycastGround();
    const contact = hit ? this.active * smoothstep(this.cut - 15, this.cut + 9, this.reach) : 0;
    this.impactLight.intensity = contact * 700;
    if (hit) {
      this.impactLight.position.copy(hit).y += 26;
      this._hitCooldown -= dt;
      if (contact > 0.5 && this._hitCooldown <= 0) {
        this._hitCooldown = 0.18;
        bus.emit(EV.IGNITE, { pos: hit.clone(), radius: 24, strength: 1 });
      }
    }

    const t = G.uTime.value;
    const flick = 0.90 + 0.06 * Math.sin(t * 13) + 0.04 * Math.sin(t * 21);
    this.mouthLight.position.copy(this.origin);
    this.mouthLight.intensity = 420 * this.active * flick * (1 - smoothstep(0, 19, this.cut));
    this.jetLight.position.copy(this.origin).addScaledVector(this.dir, (Math.max(0, this.cut) + this.reach) * 0.45);
    this.jetLight.intensity = 850 * this.active * flick;

    G.uFirePos.value.copy(hit || this.jetLight.position);
    if (hit) G.uFirePos.value.y += 10;
    G.uFireIntensity.value = this.active * (0.72 + 0.32 * flick);
  }

  _raycastGround() {
    const step = this.reach / 14;
    const p = this._hit;
    for (let i = 1; i <= 14; i++) {
      p.copy(this.origin).addScaledVector(this.dir, step * i);
      const h = height(p.x, p.z);
      if (p.y <= h + 2) {
        let lo = step * (i - 1), hi = step * i;
        for (let j = 0; j < 4; j++) {
          const distance = (lo + hi) * 0.5;
          p.copy(this.origin).addScaledVector(this.dir, distance);
          if (p.y > height(p.x, p.z) + 2) lo = distance;
          else hi = distance;
        }
        this.reach = hi;
        p.copy(this.origin).addScaledVector(this.dir, hi);
        return p.setY(height(p.x, p.z));
      }
    }
    return null;
  }

  dispose() {
    this.sparks.geometry.dispose();
    this.sparks.material.dispose();
  }
}
