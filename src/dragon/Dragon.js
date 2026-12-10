/**
 * ASHMAW — the Emberwyrm.
 *
 * There is no rigged model here; the whole creature is procedural geometry
 * posed on the CPU every frame. That gives physical behaviour (a tail that
 * whips because it is actually lagging, a neck that overshoots because it is
 * actually sprung) instead of baked clips.
 *
 * Anatomy
 * ───────
 *  spine[0..35]  snout → tail tip, world-space points. Each node is a spring
 *                on its *offset from the chest*, so the body keeps its authored
 *                proportions at any airspeed and only turns and gestures lag.
 *  body          one lofted skin: a Catmull-Rom curve through the spine carries
 *                non-circular cross-sections (deep keeled chest, narrow waist,
 *                flat belly), with normals rebuilt from the grid each frame.
 *  head          rigid lofted skull + hinged lofted jaw, horns, teeth, crest.
 *  wings         bat structure: humerus, forearm, four curved fingers and a
 *                thumb spur; the membrane is built panel by panel between the
 *                fingers and from the last finger to the flank, so every rib
 *                of the grid lies exactly on a bone.
 *  extras        instanced dorsal blades, tail spade, four three-part legs.
 *
 * Proportions live in anatomy.js, static meshes in geometry.js and the hide,
 * membrane and scale textures in skin.js. Flight paths, states and banking
 * live in DragonAnimator, so this stays "the body" and that "the performance".
 */
import * as THREE from 'three';
import { Spring3, TAU, clamp, lerp, smoothstep } from '../utils/MathX.js';
import { G } from '../materials/GlobalUniforms.js';
import { SPINE, SKULL_END, NECK_BASE, CHEST, HIP, NODE_D, BODY_LEN, PROFILE, keyed, wingBeat, wingBeatVel, spow, hash, C_DORSAL, C_FLANK, C_BELLY, FINGERS, FSEG, HUMERUS, FOREARM, INNER_COLS, PANEL_COLS, WING_V, WING_U, PRO_N } from './anatomy.js';
import { JAW_PIVOT, THIGH_LEN, SHIN_LEN, STAND_LIFT, buildLegParts } from './geometry.js';
import { shared } from './skin.js';

/* ── the dragon ──────────────────────────────────────────────────────── */

export class Dragon {
  /**
   * @param opts.simple  A reduced wyrm for the background flight: no legs, no
   *   shadow casting and a coarser body loft. Head, horns and wings are the
   *   same shared geometry, because the silhouette is what reads at distance.
   */
  constructor(materials, settings, { simple = false } = {}) {
    this.group = new THREE.Group();
    this.group.name = simple ? 'Wyrm' : 'Dragon';
    this.materials = materials;
    this.simple = simple;
    this.scale = 1.0;
    const R = shared();

    /** World position of the chest — the animator drives this. */
    this.root = new THREE.Vector3(0, 300, 0);
    this.heading = new THREE.Quaternion();
    this.bank = 0;
    this.pitch = 0;

    // ── spine ────────────────────────────────────────────────────────
    this.spine = [];
    this.springs = [];
    this._offsets = [];
    for (let i = 0; i < SPINE; i++) {
      this.spine.push(new THREE.Vector3(0, 300, -(NODE_D[i] - NODE_D[CHEST])));
      this._offsets.push(new THREE.Vector3());
      // Head and neck are stiff (deliberate look-at), the tail is loose (whip).
      let stiff, damp;
      if (i <= NECK_BASE) { const t = i / NECK_BASE; stiff = lerp(170, 110, t); damp = lerp(22, 17, t); }
      else if (i <= 19) { stiff = 130; damp = 19; }
      else { const t = (i - 19) / (SPINE - 20); stiff = lerp(80, 20, t); damp = lerp(14, 6, t); }
      this.springs.push(new Spring3(new THREE.Vector3(), stiff, damp));
    }
    this.spineTargets = this.spine.map((p) => p.clone());
    this._primed = false;

    // ── body ─────────────────────────────────────────────────────────
    this.SUB = simple ? 2 : 4;
    this.RING = simple ? 16 : 32;
    this.bodyGeo = this._buildBodyGeometry();
    this.body = new THREE.Mesh(this.bodyGeo, R.hide);
    this.body.castShadow = !simple;
    this.body.receiveShadow = true;
    this.body.frustumCulled = false;
    this.body.name = 'DragonBody';
    this.group.add(this.body);

    // ── wings ────────────────────────────────────────────────────────
    this.wings = [this._buildWing(-1), this._buildWing(1)];
    for (const w of this.wings) this.group.add(w.mesh);
    const nBones = 2 * (2 + FINGERS.length * FSEG + 1);
    this.bones = new THREE.InstancedMesh(R.bone, R.hide, nBones);
    this.knuckles = new THREE.InstancedMesh(R.knuckle, R.hide, 2 * (3 + FINGERS.length));
    for (const m of [this.bones, this.knuckles]) {
      m.castShadow = !simple;
      m.frustumCulled = false;
      this.group.add(m);
    }

    this._buildHead(R);
    this._buildBlades(R);

    // `legs` stays empty in simple mode so _poseLegs() no-ops.
    this.legs = [];
    if (!simple) this._buildLegs(R);

    // ── mouth glow + fire anchor ─────────────────────────────────────
    this.mouth = new THREE.Object3D();
    this.group.add(this.mouth);
    this.mouthDir = new THREE.Vector3(0, 0, 1);
    this.mouthGlow = new THREE.PointLight(0xff7a28, 0, 90, 2);
    this.group.add(this.mouthGlow);

    this.frame = { fwd: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) };
    this.charge = 0;      // 0..1 throat glow before a breath
    this.breathing = 0;
    this.flapPhase = 0;
    this.flapAmp = 1;
    this.flapSpeed = 1.15;
    this.mouthOpen = 0;
    this.legTuck = 1;     // 1 = tucked for flight, 0 = extended for landing

    this._tmp = {
      a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3(),
      m: new THREE.Matrix4(), q: new THREE.Quaternion(), s: new THREE.Vector3(),
      x: new THREE.Vector3(), y: new THREE.Vector3(), z: new THREE.Vector3(),
    };
  }

  /* ── geometry construction ───────────────────────────────────────── */

  _buildBodyGeometry() {
    const { SUB, RING } = this;
    const NR = (SPINE - 1 - SKULL_END) * SUB + 1;
    this.NR = NR;
    const verts = NR * (RING + 1);
    const pos = new Float32Array(verts * 3);
    const nrm = new Float32Array(verts * 3);
    const uv = new Float32Array(verts * 2);
    const col = new Float32Array(verts * 3);
    const skin = new Float32Array(verts * 3);
    const idx = [];

    // Per-ring statics.
    this.ringD = new Float32Array(NR);
    this.ringW = new Float32Array(NR);
    this.ringHU = new Float32Array(NR);
    this.ringHD = new Float32Array(NR);
    this.ringC = new Float32Array(NR * 3);
    this.ringT = new Float32Array(NR * 3);
    this.ringR = new Float32Array(NR * 3);
    this.ringB = new Float32Array(NR * 3);
    // Unit cross-section per ring vertex (x across, y up), scaled at skin time.
    this.secX = new Float32Array(RING + 1);
    this.secS = new Float32Array(RING + 1);

    for (let k = 0; k <= RING; k++) {
      const a = -Math.PI / 2 + (k / RING) * TAU;
      this.secX[k] = spow(Math.cos(a), 0.9);
      this.secS[k] = Math.sin(a);
    }

    for (let r = 0; r < NR; r++) {
      const node = SKULL_END + Math.floor(r / SUB);
      const f = (r % SUB) / SUB;
      const d = node >= SPINE - 1 ? NODE_D[SPINE - 1] : lerp(NODE_D[node], NODE_D[node + 1], f);
      this.ringD[r] = d;
      const W = keyed(PROFILE, d, 1), HU = keyed(PROFILE, d, 2), HD = keyed(PROFILE, d, 3);
      this.ringW[r] = W; this.ringHU[r] = HU; this.ringHD[r] = HD;
      const rep = Math.max(1.0, TAU * (W + (HU + HD) * 0.5) * 0.5 / 4.7);
      const plates = smoothstep(5.0, 8.0, d);
      for (let k = 0; k <= RING; k++) {
        const i = r * (RING + 1) + k;
        const s = this.secS[k];
        uv[i * 2] = (k / RING - 0.5) * rep;
        uv[i * 2 + 1] = d / 5.6;
        const belly = smoothstep(-0.62, -0.9, s) * plates;
        const dorsal = smoothstep(0.0, 0.9, s);
        skin[i * 3] = 1; skin[i * 3 + 1] = belly; skin[i * 3 + 2] = d;
        for (let c = 0; c < 3; c++) {
          const side = lerp(C_FLANK[c], C_DORSAL[c], dorsal);
          // The ember tint spreads a little past the plates onto the lower flank.
          const warm = lerp(side, C_BELLY[c], smoothstep(-0.3, -0.85, s) * 0.55 * plates);
          col[i * 3 + c] = lerp(warm, C_BELLY[c], belly);
        }
      }
    }
    for (let r = 0; r < NR - 1; r++) {
      for (let k = 0; k < RING; k++) {
        const a = r * (RING + 1) + k;
        const b = (r + 1) * (RING + 1) + k;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSkin', new THREE.BufferAttribute(skin, 3));
    geo.setIndex(idx);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 400);
    return geo;
  }

  /**
   * One wing's membrane. Columns are grouped into panels: panel 0 spans the
   * flank to the innermost finger (its leading edge follows the arm), panels
   * 1..3 span adjacent fingers. A short strip in front of the elbow is the
   * propatagium. uv.x = panel coordinate, uv.y = arm → trailing edge.
   */
  _buildWing(side) {
    const U = WING_U, V = WING_V;
    const n = U * V + PRO_N * 2;
    const pos = new Float32Array(n * 3);
    const nrm = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const idx = [];
    const cols = [];
    for (let i = 0; i < INNER_COLS; i++) cols.push({ panel: 0, t: i / (INNER_COLS - 1) });
    for (let p = 1; p <= 3; p++) for (let i = 1; i <= PANEL_COLS; i++) cols.push({ panel: p, t: i / PANEL_COLS });
    for (let i = 0; i < U; i++) {
      for (let j = 0; j < V; j++) {
        const k = i * V + j;
        uv[k * 2] = cols[i].panel + cols[i].t;
        uv[k * 2 + 1] = j / (V - 1);
      }
    }
    const quad = (a, b, a1, b1) => {
      if (side > 0) idx.push(a, b, a1, b, b1, a1);
      else idx.push(a, a1, b, b, a1, b1);
    };
    for (let i = 0; i < U - 1; i++) {
      for (let j = 0; j < V - 1; j++) quad(i * V + j, (i + 1) * V + j, i * V + j + 1, (i + 1) * V + j + 1);
    }
    const pro = U * V;
    for (let i = 0; i < PRO_N; i++) {
      uv[(pro + i * 2) * 2] = 0.5; uv[(pro + i * 2) * 2 + 1] = 0.2;
      uv[(pro + i * 2 + 1) * 2] = 0.5; uv[(pro + i * 2 + 1) * 2 + 1] = 0.05;
    }
    for (let i = 0; i < PRO_N - 1; i++) quad(pro + i * 2 + 1, pro + i * 2 + 3, pro + i * 2, pro + i * 2 + 2);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 400);

    const mesh = new THREE.Mesh(geo, shared().membrane);
    mesh.castShadow = !this.simple;
    mesh.frustumCulled = false;
    mesh.name = `Wing${side > 0 ? 'R' : 'L'}`;

    const V3 = () => new THREE.Vector3();
    return {
      side, mesh, geo, U, V, cols,
      joints: { shoulder: V3(), elbow: V3(), wrist: V3(), tip: V3(), hip: V3() },
      fingers: FINGERS.map(() => Array.from({ length: FSEG + 1 }, V3)),
      thumb: V3(),
    };
  }

  _buildHead(R) {
    const g = new THREE.Group();
    this.head = g;
    this.group.add(g);

    this.skull = new THREE.Mesh(R.skull, R.hide);
    this.skull.castShadow = !this.simple;
    g.add(this.skull);

    this.jaw = new THREE.Mesh(R.jaw, R.hide);
    this.jaw.castShadow = !this.simple;
    this.jaw.position.copy(JAW_PIVOT);
    g.add(this.jaw);

    this.eyes = new THREE.Mesh(R.eyes, R.eye.clone());   // brightness is per dragon
    g.add(this.eyes);

    // Throat glow — only visible down an open mouth, only while charging.
    this.throat = new THREE.Mesh(
      new THREE.SphereGeometry(0.4, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xff6418, transparent: true, opacity: 0, toneMapped: false }),
    );
    this.throat.position.set(0, -0.5, -1.0);
    this.throat.visible = false;
    g.add(this.throat);
  }

  /** Dorsal blades: a crest, a shoulder sail and a dwindling tail row. */
  _buildBlades(R) {
    const sizeK = [
      [5.2, 1.25], [8, 1.05], [13, 0.85], [17, 1.25], [20.5, 2.5], [23.5, 2.6], [27, 1.9],
      [31, 1.35], [36, 1.15], [44, 0.85], [52, 0.55], [58.5, 0.3],
    ];
    const list = [];
    let d = 5.3, n = 0;
    while (d < BODY_LEN - 1.2) {
      const jitter = 0.78 + 0.44 * hash(n * 1.37 + 0.5);
      const h = keyed(sizeK, d, 1) * (n % 2 ? 0.82 : 1.0) * jitter;
      const len = h * (0.78 + 0.2 * hash(n * 2.9));
      // Nearest loft ring to this distance.
      let ring = 0;
      for (let r = 1; r < this.NR; r++) if (Math.abs(this.ringD[r] - d) < Math.abs(this.ringD[ring] - d)) ring = r;
      list.push({ ring, h, len, thick: 0.16 + h * 0.1 });
      d += len * 0.8 + 0.12;
      n++;
    }
    this.bladeList = list;
    this.blades = new THREE.InstancedMesh(R.blade, R.hide, list.length);
    this.blades.castShadow = !this.simple;
    this.blades.frustumCulled = false;
    this.group.add(this.blades);
    this.spikes = this.blades;       // legacy name

    this.tailFin = new THREE.Mesh(R.spade, R.hide);
    this.tailFin.castShadow = !this.simple;
    this.tailFin.frustumCulled = false;
    this.group.add(this.tailFin);
  }

  _buildLegs(R) {
    if (!R.legs) R.legs = buildLegParts();
    const mk = (geo) => {
      const m = new THREE.InstancedMesh(geo, R.hide, 4);
      m.castShadow = true;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    };
    this.legMesh = { thigh: mk(R.legs.thigh), shin: mk(R.legs.shin), foot: mk(R.legs.foot) };
    this.legs = [];
    for (const side of [-1, 1]) for (const fore of [true, false]) this.legs.push({ side, fore });
  }

  /* ── per-frame skinning ──────────────────────────────────────────── */

  /**
   * @param pose {position, forward, bank, speed, flapAmp, flapSpeed,
   *              wingSpread, neckLook, mouthOpen, legTuck, charge}
   */
  update(dt, pose) {
    const S = this.scale;
    this.flapPhase += dt * pose.flapSpeed * TAU * 0.55;
    const flap = wingBeat(this.flapPhase);
    const flapVel = wingBeatVel(this.flapPhase);

    // ── frame ────────────────────────────────────────────────────────
    const { fwd, right, up } = this.frame;
    fwd.copy(pose.forward).normalize();
    right.set(0, 1, 0).cross(fwd);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    up.crossVectors(fwd, right).normalize();
    // Roll the frame for banking.
    const bankQ = this._tmp.q.setFromAxisAngle(fwd, -pose.bank);
    right.applyQuaternion(bankQ);
    up.applyQuaternion(bankQ);

    // ── spine targets, as offsets from the chest ─────────────────────
    const base = pose.position;
    const look = pose.neckLook;
    const neckLen = NODE_D[NECK_BASE] - NODE_D[SKULL_END];
    const fast = clamp(pose.speed / 40, 0, 1);
    const time = G.uTime.value;
    // Standing: legs down and nearly stopped. The body rides up on its legs
    // (soles end up FOOT_DROP below pose.position), the neck lifts and the
    // tail settles toward the ground.
    const stance = (1 - clamp(pose.legTuck, 0, 1)) * smoothstep(14, 2, pose.speed);
    this.stance = stance;
    const stand = stance * STAND_LIFT * S;

    let aimYaw = 0, aimPitch = 0;
    if (pose.aimAt) {
      const aim = this._tmp.a.subVectors(pose.aimAt, base).normalize();
      aimYaw = clamp(Math.atan2(aim.dot(right), aim.dot(fwd)), -0.9, 0.9);
      aimPitch = clamp(Math.asin(clamp(aim.dot(up), -1, 1)), -1.05, 0.55);
    }
    for (let i = 0; i < SPINE; i++) {
      const d = NODE_D[i] - NODE_D[CHEST];      // negative = ahead of the chest
      let lift = 0, wave = 0, reach = 0;

      if (i <= NECK_BASE) {
        // S-curve: the neck climbs out of the shoulders, then the head levels
        // off and tips slightly down — a predator looking where it is going.
        const q = clamp((NODE_D[NECK_BASE] - NODE_D[i]) / neckLen, 0, 1.4);
        const A = (2.6 + look * 7.5 + stance * 4.0) * S;
        const rise = 1 - Math.pow(1 - Math.min(q, 1), 2.2);
        lift = A * rise - (1.1 - look * 2.2) * S * Math.max(0, q - 0.82) * 2.2;
        // A raised neck is drawn back, so its length is not stretched.
        reach = -A * 0.16 * Math.min(q, 1);
        wave = Math.sin(this.flapPhase * 0.9 - i * 0.3) * 0.22 * S * q;
        lift += -flap * 0.5 * S * q * pose.flapAmp;
        if (pose.aimAt) {
          const bend = Math.max(0, NODE_D[NECK_BASE] - NODE_D[i]) * S * Math.min(q, 1);
          wave += bend * Math.sin(aimYaw) * 0.8;
          lift += bend * Math.sin(aimPitch) - A * rise * 0.85;
          reach -= bend * (1 - Math.cos(aimYaw) * Math.cos(aimPitch)) * 0.75;
        }
      } else if (i > HIP) {
        const q = (NODE_D[i] - NODE_D[HIP]) / (BODY_LEN - NODE_D[HIP]);
        // The tail droops when slow, streams out when fast, and swims.
        lift = -q * q * (5.0 - fast * 3.6) * S - Math.pow(q, 1.4) * stance * 4.6 * S;
        wave = Math.sin(this.flapPhase * 0.9 - i * 0.34) * (0.3 + q * 2.6) * S * (0.45 + 0.55 * fast);
        lift += Math.sin(this.flapPhase * 0.9 - i * 0.34 + 1.3) * q * 1.1 * S + Math.sin(q * Math.PI) * 1.6 * S * fast;
      } else {
        // Torso: the chest heaves against the wingbeat and with each breath.
        const q = 1 - Math.abs(NODE_D[i] - NODE_D[CHEST]) / 9;
        lift = (flap * 0.32 * pose.flapAmp + Math.sin(time * 1.15) * 0.14) * Math.max(0, q) * S;
      }

      this._offsets[i].set(0, 0, 0)
        .addScaledVector(fwd, -d * S + reach)
        .addScaledVector(up, lift + stand)
        .addScaledVector(right, wave);
      this.spineTargets[i].copy(base).add(this._offsets[i]);
    }

    // Springs give lag — but on the offset from the chest, not on the world
    // position. A world-space spring chasing a target that moves at 46 u/s
    // trails it by v·d/k: the head sat 6 units back and the tail 12, so the
    // neck shortened by a third and the tail stretched whenever it flew.
    for (let i = 0; i < SPINE; i++) {
      const sp = this.springs[i];
      if (!this._primed) { sp.value.copy(this._offsets[i]); sp.velocity.set(0, 0, 0); }
      if (i === CHEST) this.spine[i].copy(base).addScaledVector(up, stand);
      else this.spine[i].copy(base).add(sp.step(this._offsets[i], dt));
    }
    this._primed = true;

    this._skinBody(S);
    this._poseHead(pose, S);
    this._poseBlades(S);
    this._poseWings(pose, flap, flapVel, S);
    this._poseLegs(pose, S);

    // Mouth anchor for the fire breath.
    const gape = Math.sin(this.jaw.rotation.x);
    this.mouthDir.set(0, -0.25 * gape, 1).normalize().applyQuaternion(this.head.quaternion);
    this.mouth.position.set(0, -0.31 - 2.05 * gape, 3.12)
      .multiplyScalar(this.head.scale.x).applyQuaternion(this.head.quaternion).add(this.head.position);

    // Throat glow.
    const glow = Math.max(pose.charge, this.breathing);
    this.throat.visible = glow > 0.01;
    this.throat.material.opacity = glow * 0.7;
    this.throat.scale.setScalar(1 + glow * 0.4);
    this.eyes.material.color.setScalar(0.75 + glow * 0.75);
    this.mouthGlow.position.copy(this.mouth.position);
    this.mouthGlow.intensity = glow * 260;
  }

  _skinBody(S) {
    const { NR, RING, SUB } = this;
    const pos = this.bodyGeo.attributes.position.array;
    const nrm = this.bodyGeo.attributes.normal.array;
    const C = this.ringC, T = this.ringT, R = this.ringR, B = this.ringB;
    const { a: p, b: t, c: rv, d: bv } = this._tmp;
    const upRef = this.frame.up;
    const prevB = this._tmp.y.copy(upRef);

    for (let r = 0; r < NR; r++) {
      let node = SKULL_END + Math.floor(r / SUB);
      let f = (r % SUB) / SUB;
      if (node >= SPINE - 1) { node = SPINE - 2; f = 1; }
      const p0 = this.spine[Math.max(0, node - 1)], p1 = this.spine[node];
      const p2 = this.spine[node + 1], p3 = this.spine[Math.min(SPINE - 1, node + 2)];
      const f2 = f * f, f3 = f2 * f;
      // Catmull-Rom position and derivative.
      const w0 = -0.5 * f3 + f2 - 0.5 * f, w1 = 1.5 * f3 - 2.5 * f2 + 1;
      const w2 = -1.5 * f3 + 2 * f2 + 0.5 * f, w3 = 0.5 * f3 - 0.5 * f2;
      p.set(0, 0, 0).addScaledVector(p0, w0).addScaledVector(p1, w1).addScaledVector(p2, w2).addScaledVector(p3, w3);
      const d0 = -1.5 * f2 + 2 * f - 0.5, d1 = 4.5 * f2 - 5 * f;
      const d2 = -4.5 * f2 + 4 * f + 0.5, d3 = 1.5 * f2 - f;
      t.set(0, 0, 0).addScaledVector(p0, d0).addScaledVector(p1, d1).addScaledVector(p2, d2).addScaledVector(p3, d3);
      if (t.lengthSq() < 1e-10) t.copy(this.frame.fwd).negate();
      t.normalize();                               // points toward the tail
      // Carry the previous ring's up along the curve; no twist, no flips.
      rv.crossVectors(t, prevB);
      if (rv.lengthSq() < 1e-8) rv.copy(this.frame.right);
      rv.normalize();
      bv.crossVectors(rv, t).normalize();
      prevB.copy(bv);

      const o = r * 3;
      C[o] = p.x; C[o + 1] = p.y; C[o + 2] = p.z;
      T[o] = t.x; T[o + 1] = t.y; T[o + 2] = t.z;
      R[o] = rv.x; R[o + 1] = rv.y; R[o + 2] = rv.z;
      B[o] = bv.x; B[o + 1] = bv.y; B[o + 2] = bv.z;

      const W = this.ringW[r] * S, HU = this.ringHU[r] * S, HD = this.ringHD[r] * S;
      for (let k = 0; k <= RING; k++) {
        const s = this.secS[k];
        const x = this.secX[k] * W;
        const y = s > 0
          ? HU * Math.pow(s, 0.9) * (1 + 0.1 * Math.pow(s, 8))
          : -HD * Math.pow(-s, 0.78);
        const i = (r * (RING + 1) + k) * 3;
        pos[i] = p.x + rv.x * x + bv.x * y;
        pos[i + 1] = p.y + rv.y * x + bv.y * y;
        pos[i + 2] = p.z + rv.z * x + bv.z * y;
      }
    }

    // Normals from the grid: along × around.
    const row = RING + 1;
    for (let r = 0; r < NR; r++) {
      const ra = Math.max(0, r - 1) * row, rb = Math.min(NR - 1, r + 1) * row;
      for (let k = 0; k <= RING; k++) {
        const kk = k === RING ? 0 : k;
        const ka = (kk + RING - 1) % RING, kb = (kk + 1) % RING;
        const iA = (ra + kk) * 3, iB = (rb + kk) * 3;
        const jA = (r * row + ka) * 3, jB = (r * row + kb) * 3;
        const ax = pos[iB] - pos[iA], ay = pos[iB + 1] - pos[iA + 1], az = pos[iB + 2] - pos[iA + 2];
        const bx = pos[jB] - pos[jA], by = pos[jB + 1] - pos[jA + 1], bz = pos[jB + 2] - pos[jA + 2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const l = Math.hypot(nx, ny, nz) || 1;
        const i = (r * row + k) * 3;
        nrm[i] = nx / l; nrm[i + 1] = ny / l; nrm[i + 2] = nz / l;
      }
    }
    this.bodyGeo.attributes.position.needsUpdate = true;
    this.bodyGeo.attributes.normal.needsUpdate = true;
  }

  _poseHead(pose, S) {
    const { a: fwd, m } = this._tmp;
    fwd.subVectors(this.spine[0], this.spine[4]).normalize();
    this.head.position.copy(this.spine[2]);
    this.head.scale.setScalar(S * 1.15);
    // Object +z looks along `fwd`.
    m.lookAt(fwd, this._tmp.b.set(0, 0, 0), this.frame.up);
    this.head.quaternion.setFromRotationMatrix(m);
    this.jaw.rotation.x = pose.mouthOpen * 0.62;
  }

  _poseBlades(S) {
    const { m, x, y, z, a: p } = this._tmp;
    const C = this.ringC, T = this.ringT, R = this.ringR, B = this.ringB;
    for (let i = 0; i < this.bladeList.length; i++) {
      const b = this.bladeList[i];
      const o = b.ring * 3;
      x.set(R[o], R[o + 1], R[o + 2]).multiplyScalar(b.thick * S);
      y.set(B[o], B[o + 1], B[o + 2]).multiplyScalar(b.h * S);
      z.set(T[o], T[o + 1], T[o + 2]).multiplyScalar(b.len * S);
      const top = this.ringHU[b.ring] * 1.1 - 0.12 * b.h;
      p.set(C[o] + B[o] * top * S, C[o + 1] + B[o + 1] * top * S, C[o + 2] + B[o + 2] * top * S);
      m.makeBasis(x, y, z).setPosition(p);
      this.blades.setMatrixAt(i, m);
    }
    this.blades.instanceMatrix.needsUpdate = true;

    // Tail spade on the last ring.
    const o = (this.NR - 1) * 3;
    x.set(R[o], R[o + 1], R[o + 2]);
    y.set(B[o], B[o + 1], B[o + 2]);
    z.set(T[o], T[o + 1], T[o + 2]);
    m.makeBasis(x, y, z);
    this.tailFin.quaternion.setFromRotationMatrix(m);
    this.tailFin.position.set(C[o], C[o + 1], C[o + 2]).addScaledVector(z, -0.6 * S);
    this.tailFin.scale.setScalar(S);
  }

  /** Point on the loft's skin: ring index, lateral and vertical fractions. */
  _onBody(ringD, lat, vert, out) {
    let r = 0;
    for (let i = 1; i < this.NR; i++) if (Math.abs(this.ringD[i] - ringD) < Math.abs(this.ringD[r] - ringD)) r = i;
    const o = r * 3, S = this.scale;
    const x = this.ringW[r] * lat * S;
    const y = (vert > 0 ? this.ringHU[r] : this.ringHD[r]) * vert * S;
    return out.set(
      this.ringC[o] + this.ringR[o] * x + this.ringB[o] * y,
      this.ringC[o + 1] + this.ringR[o + 1] * x + this.ringB[o + 1] * y,
      this.ringC[o + 2] + this.ringR[o + 2] * x + this.ringB[o + 2] * y,
    );
  }

  /**
   * Wing kinematics.
   *
   * Each bone has a plan angle φ (0 = straight out, positive = swept back) and
   * an elevation θ that tilts only its outward component, which is what a
   * hinge along the body axis does. The flap wave travels shoulder → elbow →
   * wrist → fingertip with a phase delay, so the wing pushes air instead of
   * waving; the membrane then billows by an amount proportional to flap
   * velocity. Folding sweeps the humerus back, doubles the forearm forward
   * and closes the finger fan.
   */
  _poseWings(pose, flap, flapVel, S) {
    const { fwd, right, up } = this.frame;
    const amp = pose.flapAmp;
    const fold = clamp(1 - pose.wingSpread, 0, 1);
    const open = 1 - fold;
    const dir = this._tmp.d;
    const sd = this._tmp.s;

    const sFlap = (flap * amp * 0.72 + 0.13) * open + fold * 1.0;
    const eFlap = wingBeat(this.flapPhase - 0.55) * amp * 0.3 * open;
    const wFlap = wingBeat(this.flapPhase - 1.05) * amp * 0.26 * open;
    const tFlap = wingBeat(this.flapPhase - 1.6) * amp * 0.34 * open;

    let bi = 0, ki = 0;
    for (const w of this.wings) {
      const side = w.side;
      sd.copy(right).multiplyScalar(side);
      const bone = (phi, theta, pitch = 0) => {
        const cp = Math.cos(phi);
        return dir.set(0, 0, 0)
          .addScaledVector(sd, cp * Math.cos(theta))
          .addScaledVector(up, cp * Math.sin(theta) + pitch)
          .addScaledVector(fwd, -Math.sin(phi))
          .normalize();
      };
      const J = w.joints;
      this._onBody(21.2, side * 0.62, 0.68, J.shoulder);
      this._onBody(34.0, side * 0.8, 0.15, J.hip);

      J.elbow.copy(J.shoulder).addScaledVector(bone(lerp(0.5, 1.2, fold), sFlap, fold * 0.42), HUMERUS * S);
      const eAngle = sFlap + eFlap - 0.06 * open;
      J.wrist.copy(J.elbow).addScaledVector(bone(lerp(-0.62, -1.42, fold), eAngle * open, -fold * 0.62), FOREARM * S);
      const wAngle = (eAngle + wFlap - 0.03) * open;

      for (let f = 0; f < FINGERS.length; f++) {
        const F = FINGERS[f];
        const pts = w.fingers[f];
        pts[0].copy(J.wrist);
        const seg = F.len * S * (1 - fold * 0.3) / FSEG;
        for (let j = 0; j < FSEG; j++) {
          const q = (j + 0.5) / FSEG;
          const phi = lerp(F.phi + F.curl * q, 1.42 + f * 0.05 + 0.1 * q, fold);
          // The tip trails the knuckle: the last link in the phase chain.
          const theta = wAngle + tFlap * q * q - 0.1 * q * open;
          pts[j + 1].copy(pts[j]).addScaledVector(bone(phi, theta, -fold * (0.04 + f * 0.13 + 0.1 * q)), seg);
        }
      }
      J.tip.copy(w.fingers[0][FSEG]);
      w.thumb.copy(J.wrist).addScaledVector(bone(-0.9, wAngle + 0.5, -fold * 0.9), 3.0 * S);

      this._skinMembrane(w, flapVel, amp * open, S);

      // Bones.
      const put = (from, to, thick) => { this._bone(bi++, from, to, thick * S); };
      put(J.shoulder, J.elbow, 0.85);
      put(J.elbow, J.wrist, 0.62);
      for (let f = 0; f < FINGERS.length; f++) {
        let th = 0.40 - f * 0.04;
        for (let j = 0; j < FSEG; j++) { put(w.fingers[f][j], w.fingers[f][j + 1], th); th *= 0.8; }
      }
      put(J.wrist, w.thumb, 0.34);
      const ball = (at, r) => {
        this._tmp.m.makeScale(r * S, r * S, r * S).setPosition(at);
        this.knuckles.setMatrixAt(ki++, this._tmp.m);
      };
      ball(J.shoulder, 1.35); ball(J.elbow, 0.72); ball(J.wrist, 0.54);
      for (let f = 0; f < FINGERS.length; f++) ball(w.fingers[f][FSEG], 0.16);
    }
    this.bones.instanceMatrix.needsUpdate = true;
    this.knuckles.instanceMatrix.needsUpdate = true;
  }

  _bone(i, from, to, thick) {
    const { m, q, x, y } = this._tmp;
    y.subVectors(to, from);
    const len = y.length() || 0.001;
    q.setFromUnitVectors(x.set(0, 1, 0), y.divideScalar(len));
    m.compose(from, q, x.set(thick, len, thick));
    this.bones.setMatrixAt(i, m);
  }

  _skinMembrane(w, flapVel, amp, S) {
    const { U, V, cols } = w;
    const pos = w.geo.attributes.position.array;
    const nrm = w.geo.attributes.normal.array;
    const J = w.joints;
    const upV = this.frame.up;
    const { a, b, c: tmp, x: lead, y: chord } = this._tmp;
    const time = G.uTime.value;
    // Air pressure bellies the skin up in a glide; the stroke adds to or
    // reverses it, so it balloons on the downstroke and snaps taut on the up.
    const billow = (1.52 - flapVel * amp * 1.92) * S;
    const armLen1 = J.shoulder.distanceTo(J.elbow);
    const armLen = armLen1 + J.elbow.distanceTo(J.wrist);

    const finger = (f, v, out) => {
      const pts = w.fingers[f];
      const x = clamp(v, 0, 1) * FSEG;
      const j = Math.min(FSEG - 1, Math.floor(x));
      return out.lerpVectors(pts[j], pts[j + 1], x - j);
    };

    for (let i = 0; i < U; i++) {
      const { panel, t } = cols[i];
      const bow = Math.sin(t * Math.PI);
      // The trailing edge is slack between ribs and bows in toward the arm.
      const scallop = 1 - bow * (panel === 0 ? 0.24 : 0.15);
      if (panel === 0) {
        // Arm chain by arc length, and its departure from the straight chord.
        const s = t * armLen;
        if (s < armLen1) lead.lerpVectors(J.shoulder, J.elbow, s / armLen1);
        else lead.lerpVectors(J.elbow, J.wrist, (s - armLen1) / (armLen - armLen1));
        chord.lerpVectors(J.shoulder, J.wrist, t);
        lead.sub(chord);
      }
      for (let j = 0; j < V; j++) {
        const v = j / (V - 1);
        const vv = v * scallop;
        if (panel === 0) {
          a.lerpVectors(J.shoulder, J.hip, vv);
          finger(3, vv, b);
          tmp.lerpVectors(a, b, t).addScaledVector(lead, (1 - v) * (1 - v));
        } else {
          finger(4 - panel, vv, a);
          finger(3 - panel, vv, b);
          tmp.lerpVectors(a, b, t);
        }
        const belly = bow * Math.sin(Math.min(1, v * 1.15) * Math.PI * 0.5 + 0.0) * (0.35 + 0.65 * v);
        const ripple = Math.sin(time * 5.8 + (panel + t) * 7.0 - v * 5.0) * 0.29 * S * v * v * bow;
        tmp.addScaledVector(upV, billow * belly * (panel === 0 ? 1.5 : 1.0) + ripple);
        const k = (i * V + j) * 3;
        pos[k] = tmp.x; pos[k + 1] = tmp.y; pos[k + 2] = tmp.z;
      }
    }

    // Normals from the grid.
    for (let i = 0; i < U; i++) {
      for (let j = 0; j < V; j++) {
        const k = i * V + j;
        const i0 = Math.max(0, i - 1) * V + j, i1 = Math.min(U - 1, i + 1) * V + j;
        const j0 = i * V + Math.max(0, j - 1), j1 = i * V + Math.min(V - 1, j + 1);
        a.set(pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1], pos[i1 * 3 + 2] - pos[i0 * 3 + 2]);
        b.set(pos[j1 * 3] - pos[j0 * 3], pos[j1 * 3 + 1] - pos[j0 * 3 + 1], pos[j1 * 3 + 2] - pos[j0 * 3 + 2]);
        tmp.crossVectors(a, b);
        const len = tmp.length();
        if (len < 1e-9) tmp.copy(upV); else tmp.multiplyScalar(w.side / len);
        nrm[k * 3] = tmp.x; nrm[k * 3 + 1] = tmp.y; nrm[k * 3 + 2] = tmp.z;
      }
    }

    // Propatagium: the taut skin in front of the elbow, shoulder → wrist.
    const pro = U * V;
    for (let i = 0; i < PRO_N; i++) {
      const t = i / (PRO_N - 1);
      const s = t * armLen;
      if (s < armLen1) a.lerpVectors(J.shoulder, J.elbow, s / armLen1);
      else a.lerpVectors(J.elbow, J.wrist, (s - armLen1) / (armLen - armLen1));
      b.lerpVectors(J.shoulder, J.wrist, t);
      // The tendon edge sags a little back toward the arm.
      b.lerp(a, 0.22 * Math.sin(t * Math.PI));
      const k0 = (pro + i * 2) * 3, k1 = (pro + i * 2 + 1) * 3;
      pos[k0] = a.x; pos[k0 + 1] = a.y; pos[k0 + 2] = a.z;
      pos[k1] = b.x; pos[k1 + 1] = b.y; pos[k1 + 2] = b.z;
    }
    a.subVectors(J.wrist, J.shoulder);
    b.subVectors(J.elbow, J.shoulder);
    tmp.crossVectors(b, a);
    if (tmp.lengthSq() < 1e-9) tmp.copy(upV);
    tmp.normalize();
    if (tmp.dot(upV) < 0) tmp.negate();
    for (let i = 0; i < PRO_N * 2; i++) {
      const k = (pro + i) * 3;
      nrm[k] = tmp.x; nrm[k + 1] = tmp.y; nrm[k + 2] = tmp.z;
    }

    w.geo.attributes.position.needsUpdate = true;
    w.geo.attributes.normal.needsUpdate = true;
  }

  /**
   * Legs. Each segment is given an angle in the body's side plane, measured
   * from straight down and positive toward the tail, plus a small outward
   * splay. In flight the hind legs trail and the forelegs fold against the
   * chest; for landing both swing under the body and the feet go flat.
   */
  _poseLegs(pose, S) {
    if (!this.legs.length) return;
    const tuck = clamp(pose.legTuck, 0, 1);
    const { fwd, right, up } = this.frame;
    const { a: hip, b: knee, c: ankle, m, x, y, z } = this._tmp;

    const seg = (theta, splay, side) => {
      // y = "up the limb", z = toe direction, x = lateral.
      y.set(0, 0, 0)
        .addScaledVector(up, Math.cos(theta))
        .addScaledVector(fwd, Math.sin(theta))
        .addScaledVector(right, -side * splay)
        .normalize();
      x.copy(right).addScaledVector(y, -right.dot(y)).normalize();
      z.crossVectors(x, y);
    };

    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i];
      const k = (leg.fore ? 0.84 : 1.0) * S;
      const tThigh = leg.fore ? lerp(0.30, 0.95, tuck) : lerp(-0.50, 1.05, tuck);
      const tShin  = leg.fore ? lerp(-0.25, -1.35, tuck) : lerp(0.60, 1.42, tuck);
      const tFoot  = leg.fore ? lerp(0.0, -0.75, tuck) : lerp(0.0, 1.15, tuck);
      const splay = lerp(0.24, 0.1, tuck);

      this._onBody(leg.fore ? 22.6 : 31.4, leg.side * 0.78, -0.42, hip);

      seg(tThigh, splay, leg.side);
      m.makeBasis(x, y, z).scale(this._tmp.s.set(k, k, k)).setPosition(hip);
      this.legMesh.thigh.setMatrixAt(i, m);
      knee.copy(hip).addScaledVector(y, -THIGH_LEN * k);

      seg(tShin, splay * 0.5, leg.side);
      m.makeBasis(x, y, z).scale(this._tmp.s.set(k, k, k)).setPosition(knee);
      this.legMesh.shin.setMatrixAt(i, m);
      ankle.copy(knee).addScaledVector(y, -SHIN_LEN * k);

      seg(tFoot, 0, leg.side);
      m.makeBasis(x, y, z).scale(this._tmp.s.set(k, k, k)).setPosition(ankle);
      this.legMesh.foot.setMatrixAt(i, m);
    }
    for (const mesh of Object.values(this.legMesh)) mesh.instanceMatrix.needsUpdate = true;
  }

  setScale(s) { this.scale = s; }

  /** Only what this instance owns; skull, limbs and materials are shared. */
  dispose() {
    this.bodyGeo.dispose();
    for (const w of this.wings) w.geo.dispose();
    this.throat.geometry.dispose();
    this.throat.material.dispose();
    this.eyes.material.dispose();
    for (const m of [this.bones, this.knuckles, this.blades, ...Object.values(this.legMesh ?? {})]) m.dispose();
  }
}
