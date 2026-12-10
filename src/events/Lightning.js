/**
 * Lightning you can actually see.
 *
 * The storm used to be a light that blinked. Now every strike is a real bolt:
 * a stepped leader grown by recursive midpoint displacement, with forked
 * branches that thin and die before reaching the ground, rendered as
 * camera-facing ribbons in HDR so bloom does the glow.
 *
 * Two flavours:
 *   storm     — cloud-to-ground, from the cloud deck to a terrain point. If it
 *               lands in the forest it starts a wildfire.
 *   volcanic  — "dirty thunderstorm" discharges crawling through the eruption
 *               column. Ash particles colliding in the plume charge up exactly
 *               like a thundercloud; real eruptions do this, and it is the
 *               single most apocalyptic image a volcano produces.
 *
 * Rendering: each bolt is one BufferGeometry of quads (4 verts per segment),
 * expanded in view space in the vertex shader so the ribbon is always
 * face-on. Two draws per bolt share that geometry: a thin white-hot core and a
 * wide, faint corona.
 */
import * as THREE from 'three';
import { bus, EV } from '../core/EventBus.js';
import { height, canPlant, WORLD } from '../world/Heightfield.js';
import { G } from '../materials/GlobalUniforms.js';

const MAX_SEG = 520;
const POOL = 6;

const VS = /* glsl */`
  attribute vec3 aOther;
  attribute float aSide;
  attribute float aWidth;
  attribute float aBright;
  attribute float aTravel;
  uniform float uWidthMul;
  uniform float uPixelHeight;
  varying float vSide;
  varying float vBright;
  varying float vTravel;
  void main(){
    vSide = aSide;
    vBright = aBright;
    vTravel = aTravel;
    vec4 a = modelViewMatrix * vec4(position, 1.0);
    vec4 b = modelViewMatrix * vec4(aOther, 1.0);
    vec3 d = normalize(b.xyz - a.xyz + 1e-5);
    vec3 across = cross(d, normalize(-a.xyz));
    vec3 n = across / max(length(across), 0.0001);
    // Keep a minimum on-screen width so distant bolts don't alias to nothing.
    float pixel = (2.0 * max(-a.z, 0.01)) / (projectionMatrix[1][1] * uPixelHeight);
    float w = max(aWidth, pixel * 0.51) * uWidthMul;
    a.xyz += n * aSide * w;
    gl_Position = projectionMatrix * a;
  }`;

const FS = /* glsl */`
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uFalloff;
  uniform float uTravel;
  varying float vSide;
  varying float vBright;
  varying float vTravel;
  void main(){
    float head = 1.0 - smoothstep(uTravel - 0.012, uTravel, vTravel);
    float k = exp(-vSide * vSide * uFalloff) * (1.0 - smoothstep(0.72, 1.0, abs(vSide))) * head;
    gl_FragColor = vec4(uColor * k * vBright * uIntensity, 1.0);
  }`;

export class Lightning {
  constructor({ lights } = {}) {
    this.group = new THREE.Group();
    this.group.name = 'Lightning';
    this.strikeLight = lights?.strike ?? null;
    this.pool = [];
    for (let i = 0; i < POOL; i++) this.pool.push(this._makeBolt());

    this.volcanic = 0;        // 0..1 rate of plume discharges, set by Eruption
    this._volcT = 0;
    this._vent = new THREE.Vector3();
    this.flash = 0;
    this.flashSpan = new THREE.Vector3();
    this._viewport = new THREE.Vector4();

    this._unsub = bus.on(EV.LIGHTNING, (e) => {
      if (e?.to) this.strike(e.from, e.to, { volcanic: !!e.volcanic });
    });
  }

  _makeBolt() {
    const n = MAX_SEG * 4;
    const geo = new THREE.BufferGeometry();
    const attr = (k, size) => {
      const a = new THREE.BufferAttribute(new Float32Array(n * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(k, a);
      return a;
    };
    const A = {
      position: attr('position', 3),
      aOther: attr('aOther', 3),
      aSide: attr('aSide', 1),
      aWidth: attr('aWidth', 1),
      aBright: attr('aBright', 1),
      aTravel: attr('aTravel', 1),
    };
    const idx = new Uint16Array(MAX_SEG * 6);
    for (let s = 0; s < MAX_SEG; s++) {
      const v = s * 4;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], s * 6);
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);

    const mk = (widthMul, falloff, intensity) => new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0.75, 0.85, 1.0) },
        uIntensity: { value: 0 },
        uWidthMul: { value: widthMul },
        uFalloff: { value: falloff },
        uPixelHeight: { value: 640 },
        uTravel: { value: 0 },
      },
      vertexShader: VS, fragmentShader: FS,
      // MAX, not additive: adjacent segment quads overlap at every joint, and
      // additive blending doubled the brightness there — the bolt rendered as
      // a ladder of bright rungs. Max blending makes the overlap invisible.
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      side: THREE.DoubleSide,
      userData: { base: intensity },
    });
    const core = new THREE.Mesh(geo, mk(1, 1.8, 12.0));
    const corona = new THREE.Mesh(geo, mk(4.1, 2.7, 0.80));
    for (const m of [core, corona]) {
      m.frustumCulled = false;
      m.visible = false;
      m.renderOrder = 9;
      m.onBeforeRender = renderer => {
        m.material.uniforms.uPixelHeight.value = Math.max(1, renderer.getCurrentViewport(this._viewport).w);
      };
      this.group.add(m);
    }
    return { geo, A, core, corona, age: 0, life: 0, leader: 0, returnAt: 0, power: 0, busy: false,
      center: new THREE.Vector3(), span: new THREE.Vector3() };
  }

  /* ── bolt shape ───────────────────────────────────────────────────── */

  /**
   * Midpoint displacement: split each segment, kick the midpoint sideways by an
   * amount proportional to its length, recurse. Branches leave at a random
   * midpoint heading roughly the way the parent was going, and are shorter,
   * thinner and dimmer.
   */
  _grow(from, to, { width, bright, depth, out, branchChance, flight = 0, reach = 1, twig = false }) {
    let pts = [from.clone(), to.clone()];
    const len = from.distanceTo(to);
    let disp = len * 0.18;
    for (let d = 0; d < depth; d++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const m = a.clone().lerp(b, 0.42 + Math.random() * 0.16);
        m.x += (Math.random() - 0.5) * disp;
        m.y += (Math.random() - 0.5) * disp * 0.2;
        m.z += (Math.random() - 0.5) * disp;
        next.push(m, b);
      }
      pts = next;
      disp *= 0.54;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      // Taper toward the tip so branches end in a hair, not a stub.
      const t = i / (pts.length - 1);
      const end = (i + 1) / (pts.length - 1);
      const taper = twig ? 0.90 : 0.47;
      out.push({ a: pts[i], b: pts[i + 1], w: width * (1 - t * taper),
        br: bright * (1 - t * (twig ? 0.82 : 0.31)), start: flight + t * reach, end: flight + end * reach });
    }

    if (depth >= 5) {
      for (let i = 2; i < pts.length - 3; i++) {
        if (Math.random() > branchChance) continue;
        const a = pts[i];
        const dir = pts[i + 1].clone().sub(pts[i - 1]).normalize();
        dir.x += (Math.random() - 0.5) * 1.4;
        dir.z += (Math.random() - 0.5) * 1.4;
        dir.y = dir.y * 0.70 + (Math.random() - 0.68) * 0.64;
        dir.normalize();
        const bl = len * (0.12 + Math.random() * 0.22) * (1 - i / pts.length);
        this._grow(a, a.clone().addScaledVector(dir, bl), {
          width: width * 0.45, bright: bright * 0.55, depth: depth - 2, out, branchChance: branchChance * 0.5,
          flight: flight + i / (pts.length - 1) * reach, reach: reach * 0.21, twig: true,
        });
      }
    }
    return out;
  }

  _writeBolt(bolt, segs) {
    const { A } = bolt;
    const n = Math.min(segs.length, MAX_SEG);
    for (let s = 0; s < n; s++) {
      const { a, b, w, br, start, end } = segs[s];
      for (let k = 0; k < 4; k++) {
        const v = s * 4 + k;
        const self = k < 2 ? a : b, other = k < 2 ? b : a;
        // The far end's "other" points backward, so flip its side to keep winding.
        const side = (k % 2 === 0 ? 1 : -1) * (k < 2 ? 1 : -1);
        A.position.setXYZ(v, self.x, self.y, self.z);
        A.aOther.setXYZ(v, other.x, other.y, other.z);
        A.aSide.setX(v, side);
        A.aWidth.setX(v, w);
        A.aBright.setX(v, br);
        A.aTravel.setX(v, k < 2 ? start : end);
      }
    }
    for (const k in A) A[k].needsUpdate = true;
    bolt.geo.setDrawRange(0, n * 6);
  }

  /* ── api ──────────────────────────────────────────────────────────── */

  /** Fire a bolt from `from` to `to` (world space). */
  strike(from, to, { volcanic = false, ignite = !volcanic } = {}) {
    const bolt = this.pool.find((b) => !b.busy) ?? this.pool.reduce((a, b) => (a.age > b.age ? a : b));
    const segs = this._grow(from, to, {
      width: volcanic ? 0.68 : 1.34, bright: 1, depth: volcanic ? 6 : 7, out: [],
      branchChance: volcanic ? 0.17 : 0.12,
    });
    this._writeBolt(bolt, segs);
    bolt.busy = true;
    bolt.age = 0;
    bolt.life = volcanic ? 0.30 + Math.random() * 0.14 : 0.44 + Math.random() * 0.15;
    bolt.leader = 0.035 + Math.random() * 0.022;
    bolt.returnAt = bolt.leader + 0.073 + Math.random() * 0.074;
    bolt.power = volcanic ? 0.37 : 0.89;
    bolt.center.copy(from).lerp(to, 0.5);
    bolt.span.subVectors(to, from).multiplyScalar(0.5);
    const col = volcanic ? new THREE.Color(0.79, 0.85, 1.0) : new THREE.Color(0.78, 0.88, 1.0);
    for (const m of [bolt.core, bolt.corona]) {
      m.material.uniforms.uColor.value.copy(col);
      m.material.uniforms.uIntensity.value = 0;
      m.visible = true;
    }

    bus.emit(EV.STRIKE, { from: from.clone(), to: to.clone(), volcanic });
    if (!volcanic) {
      if (ignite && canPlant(to.x, to.z)) {
        bus.emit(EV.IGNITE, { pos: to.clone(), radius: 18, strength: 0.8 });
      }
    }
    return bolt;
  }

  /** A cloud-to-ground strike somewhere near `around` (defaults to the map). */
  stormStrike(around = null, spread = 900) {
    const cx = around?.x ?? 0, cz = around?.z ?? 150;
    const x = cx + (Math.random() - 0.5) * spread * 2;
    const z = cz + (Math.random() - 0.5) * spread * 2;
    const to = new THREE.Vector3(x, height(x, z), z);
    const from = new THREE.Vector3(x + (Math.random() - 0.5) * 300, 820 + Math.random() * 160, z + (Math.random() - 0.5) * 300);
    return this.strike(from, to);
  }

  /** Set the eruption plume discharge rate (0 = off). */
  setVolcanic(rate, vent) {
    this.volcanic = rate;
    if (vent) this._vent.copy(vent);
  }

  _volcanicBolt() {
    const V = this._vent;
    // Discharges live in the lower-middle of the column, where the ash is
    // densest, and mostly run sideways and down through it.
    const r = () => (Math.random() - 0.5);
    const k = 176 + Math.random() * 460;
    const drift = k * 0.10 + k * k * 0.00019, wind = G.uWindDir.value;
    const top = new THREE.Vector3(V.x + wind.x * drift + r() * 140, V.y + k, V.z + wind.y * drift + r() * 140);
    const toGround = Math.random() < 0.20;
    let end;
    if (toGround) {
      const a = Math.random() * Math.PI * 2, d = WORLD.volcano.craterR * (1 + Math.random() * 2.5);
      const x = V.x + Math.cos(a) * d, z = V.z + Math.sin(a) * d;
      end = new THREE.Vector3(x, height(x, z), z);
    } else {
      end = top.clone().add(new THREE.Vector3(r() * 330, -50 - Math.random() * 128, r() * 330));
    }
    this.strike(top, end, { volcanic: true });
  }

  /* ── frame ────────────────────────────────────────────────────────── */

  update(dt) {
    // Volcanic discharges come in bursts: Poisson with a jittered rate.
    if (this.volcanic > 0.01) {
      this._volcT -= dt;
      if (this._volcT <= 0) {
        this._volcanicBolt();
        if (Math.random() < 0.35) this._volcanicBolt();
        this._volcT = (0.12 + Math.random() * 0.9) / this.volcanic;
      }
    }

    let strongest = 0;
    let source = null;
    for (const b of this.pool) {
      if (!b.busy) continue;
      b.age += dt;
      const t = b.age / b.life;
      if (t >= 1) {
        b.busy = false;
        b.core.visible = b.corona.visible = false;
        continue;
      }
      // Return strokes use the same channel and light envelope on the bolt,
      // nearby surfaces and suspended ash. The cooling afterglow is much dimmer.
      const since = b.age - b.leader;
      const first = since < 0 ? 0 : Math.exp(-since / 0.037);
      const elapsed = b.age - b.returnAt;
      const second = elapsed < 0 ? 0 : 0.53 * Math.exp(-elapsed / 0.039);
      const env = Math.min(1, first + second);
      const residual = since < 0 ? 0.085 : 0.066 * (1 - t) ** 2;
      if (env * b.power > strongest) {
        strongest = env * b.power;
        source = b;
      }
      for (const m of [b.core, b.corona]) {
        m.material.uniforms.uTravel.value = since < 0 ? b.age / b.leader : 1.32;
        m.material.uniforms.uIntensity.value = m.material.userData.base * (env + residual);
      }
    }
    this.flash = strongest;
    if (source) this.flashSpan.copy(source.span);
    if (this.strikeLight) {
      if (source) this.strikeLight.position.copy(source.center);
      this.strikeLight.intensity = strongest * 12500;
    }
  }

  dispose() {
    this._unsub?.();
    for (const b of this.pool) { b.geo.dispose(); b.core.material.dispose(); b.corona.material.dispose(); }
  }
}
