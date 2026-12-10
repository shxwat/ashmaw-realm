/**
 * First-person movement over the heightfield, with drag-to-look, jumping,
 * solid village footprints and a small gait offset at eye level.
 */
import * as THREE from 'three';
import { height, normalAt, isOnLava, WORLD } from '../world/Heightfield.js';
import { clamp, damp } from '../utils/MathX.js';

const EYE = 1.72;
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft',
  'ArrowDown', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space']);

export class WalkController {
  constructor(camera, canvas, village) {
    this.camera = camera;
    this.canvas = canvas;
    this.village = village;
    this.active = false;

    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.keys = new Set();
    this.stride = 0;
    this.bob = 0;
    this.grounded = true;

    this._hint = document.getElementById('walkhint');

    this.pad = document.getElementById('walkpad');
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    const stopDrag = () => { this.dragPointer = null; };
    canvas.addEventListener('pointerdown', e => {
      if (!this.active || !e.isPrimary || e.button !== 0) return;
      this.dragPointer = e.pointerId;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    }, options);
    canvas.addEventListener('pointermove', e => {
      if (e.pointerId !== this.dragPointer) return;
      this.yaw -= (e.clientX - this.dragX) * 0.004;
      this.pitch = clamp(this.pitch - (e.clientY - this.dragY) * 0.004, -1.35, 1.35);
      this.dragX = e.clientX;
      this.dragY = e.clientY;
    }, options);
    canvas.addEventListener('lostpointercapture', stopDrag, options);
    window.addEventListener('keydown', e => {
      if (!this.active || !MOVE_KEYS.has(e.code) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'Space' && !e.repeat && this.grounded) {
        this.vel.y = 4.0;
        this.grounded = false;
      }
    }, options);
    window.addEventListener('keyup', e => this.keys.delete(e.code), options);
    window.addEventListener('blur', () => { this.keys.clear(); stopDrag(); }, options);
    for (const button of this.pad?.querySelectorAll('[data-move]') ?? []) {
      const key = button.dataset.move;
      button.addEventListener('pointerdown', e => {
        e.preventDefault();
        button.setPointerCapture(e.pointerId);
        this.keys.add(key);
      }, options);
      button.addEventListener('lostpointercapture', () => this.keys.delete(key), options);
    }
  }

  enter(spot = WORLD.village) {
    this.active = true;
    this.keys.clear();
    this.dragPointer = null;
    const { x, z } = this.village?.walkSpawn ?? spot;
    this.pos.set(x, height(x, z) + EYE, z);
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.stride = this.bob = 0;
    this.yaw = Math.atan2(x - WORLD.village.x, z - WORLD.village.z);
    this.pitch = 0;
    this.canvas.classList.add('is-walking');
    if (this._hint) this._hint.hidden = false;
    if (this.pad) this.pad.hidden = false;
    this.update(0);
  }

  exit() {
    this.active = false;
    this.keys.clear();
    this.dragPointer = null;
    this.canvas.classList.remove('is-walking');
    if (this._hint) this._hint.hidden = true;
    if (this.pad) this.pad.hidden = true;
  }

  /** Step out at a picked spot, if a person could stand there. */
  teleport(x, z) {
    if (!this.canMove(x, z, Infinity)) return false;
    this.pos.set(x, height(x, z) + EYE, z);
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.update(0);
    return true;
  }

  canMove(x, z, floor) {
    const ground = height(x, z);
    return ground > 3.1 && ground <= floor + 0.48 &&
      !isOnLava(x, z) && !this.village?.blocksWalking(x, z);
  }

  update(dt) {
    if (!this.active) return;

    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const k = this.keys;
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const speed = run ? 6.4 : 3.2;
    const wish = new THREE.Vector3();
    if (k.has('KeyW') || k.has('ArrowUp')) wish.add(fwd);
    if (k.has('KeyS') || k.has('ArrowDown')) wish.sub(fwd);
    if (k.has('KeyD') || k.has('ArrowRight')) wish.add(right);
    if (k.has('KeyA') || k.has('ArrowLeft')) wish.sub(right);
    const moving = wish.lengthSq() > 0;
    if (moving) wish.normalize().multiplyScalar(speed);

    // Slope resistance: uphill is slower.
    const n = normalAt(this.pos.x, this.pos.z, 2);
    const slopeFactor = clamp(1 - (1 - n[1]) * 1.4, 0.35, 1);
    wish.multiplyScalar(slopeFactor);

    this.vel.x = damp(this.vel.x, wish.x, 0.00005, dt);
    this.vel.z = damp(this.vel.z, wish.z, 0.00005, dt);
    this.vel.y -= 22 * dt;

    const next = this.pos.clone().addScaledVector(this.vel, dt);

    // Slide along walls rather than stopping both movement axes at corners.
    const floor = this.pos.y - EYE;
    if (!this.canMove(next.x, next.z, floor)) {
      if (this.canMove(next.x, this.pos.z, floor)) {
        next.z = this.pos.z;
        this.vel.z = 0;
      } else if (this.canMove(this.pos.x, next.z, floor)) {
        next.x = this.pos.x;
        this.vel.x = 0;
      } else {
        next.x = this.pos.x;
        next.z = this.pos.z;
        this.vel.x = this.vel.z = 0;
      }
    }

    const ground = height(next.x, next.z) + EYE;
    if (next.y <= ground) {
      next.y = ground;
      this.vel.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }
    this.pos.copy(next);

    // ── gait ─────────────────────────────────────────────────────────
    const sp = Math.hypot(this.vel.x, this.vel.z);
    this.stride += dt * sp * (run ? 1.5 : 1.9);
    const amp = clamp(sp / speed, 0, 1) * (run ? 0.042 : 0.024);
    this.bob = damp(this.bob, Math.sin(this.stride * 2) * amp, 0.0001, dt);
    const sway = Math.sin(this.stride) * amp * 0.6;

    this.camera.position.set(this.pos.x, this.pos.y + this.bob, this.pos.z);
    this.camera.position.addScaledVector(right, sway);

    // Look — apply as an explicit basis so roll never creeps in.
    const look = new THREE.Vector3(
      -Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    this.camera.lookAt(this.camera.position.clone().add(look));
    // A touch of head roll into the stride.
    this.camera.rotateZ(Math.sin(this.stride) * amp * 0.25);
  }

  dispose() {
    this.exit();
    this.listeners.abort();
  }
}
