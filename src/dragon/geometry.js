/**
 * Emberwyrm static geometry: lofts, horns, spikes, skull, jaw, legs,
 * tail spade and eyes. Built once at boot and posed by Dragon.
 */
import * as THREE from 'three';
import * as BGU from 'three/addons/utils/BufferGeometryUtils.js';
import { TAU, lerp, smoothstep } from '../utils/MathX.js';
import { keyed, gauss, spow, hash, C_FLANK, C_HORN0, C_HORN1, C_TOOTH0, C_TOOTH1, C_CLAW, C_MOUTH } from './anatomy.js';

/* ── static geometry helpers ─────────────────────────────────────────── */

/**
 * Give a geometry the attribute set the hide shader expects, so anything can
 * be merged with anything: position, normal, uv, colour and aSkin
 * (x = how much scale texture, y = belly-plate weight, z = distance along).
 */
export function finish(geo, color, skin = 1) {
  const n = geo.attributes.position.count;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  // Mixed indexed / non-indexed parts cannot be merged; index everything.
  if (!geo.index) geo.setIndex(Array.from({ length: n }, (_, i) => i));
  if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!geo.attributes.color) {
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = color[0]; c[i * 3 + 1] = color[1]; c[i * 3 + 2] = color[2]; }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  if (!geo.attributes.aSkin) {
    const s = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) s[i * 3] = skin;
    geo.setAttribute('aSkin', new THREE.BufferAttribute(s, 3));
  }
  for (const k of Object.keys(geo.attributes)) {
    if (!['position', 'normal', 'uv', 'color', 'aSkin'].includes(k)) geo.deleteAttribute(k);
  }
  return geo;
}

/**
 * Loft closed cross-sections along local z. `shape(z, cos, sin)` returns the
 * section point [x, y]. No seam vertices: the ring wraps, and UVs come from a
 * mirrored side projection, so smooth normals have nowhere to break.
 */
function loft(zs, shape, ring = 22, { color = C_FLANK, skin = 1, uvScale = 1 / 5.6 } = {}) {
  const pos = [], uv = [], idx = [];
  for (let s = 0; s < zs.length; s++) {
    for (let k = 0; k < ring; k++) {
      const a = -Math.PI / 2 + (k / ring) * TAU;
      const [x, y] = shape(zs[s], Math.cos(a), Math.sin(a));
      pos.push(x, y, zs[s]);
      uv.push(zs[s] * uvScale, (y + Math.abs(x) * 0.7) * uvScale);
    }
  }
  // Ring k runs belly → +x → top → −x; z ascending. Outward = (k+1 − k) × (s+1 − s).
  for (let s = 0; s < zs.length - 1; s++) {
    for (let k = 0; k < ring; k++) {
      const a = s * ring + k, b = s * ring + (k + 1) % ring;
      const c = a + ring, d = b + ring;
      idx.push(a, b, c, b, d, c);
    }
  }
  // End caps as fans around the section centroid.
  for (const end of [0, zs.length - 1]) {
    let cx = 0, cy = 0;
    for (let k = 0; k < ring; k++) { cx += pos[(end * ring + k) * 3]; cy += pos[(end * ring + k) * 3 + 1]; }
    const ci = pos.length / 3;
    pos.push(cx / ring, cy / ring, zs[end]);
    uv.push(zs[end] * uvScale, 0);
    for (let k = 0; k < ring; k++) {
      const a = end * ring + k, b = end * ring + (k + 1) % ring;
      if (end === 0) idx.push(ci, b, a); else idx.push(ci, a, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return finish(geo, color, skin);
}

/** A tapered, curved horn: `curve(t)` → Vector3, `radius(t)` → number. */
function horn(curve, radius, { segs = 14, radial = 7, c0 = C_HORN0, c1 = C_HORN1 } = {}) {
  const pos = [], col = [], idx = [];
  const p = new THREE.Vector3(), q = new THREE.Vector3(), t = new THREE.Vector3();
  const n = new THREE.Vector3(), b = new THREE.Vector3();
  const ref = new THREE.Vector3(0.31, 0.9, 0.3).normalize();
  for (let s = 0; s <= segs; s++) {
    const u = s / segs;
    p.copy(curve(u));
    q.copy(curve(Math.min(1, u + 0.02))).sub(curve(Math.max(0, u - 0.02)));
    t.copy(q).normalize();
    n.crossVectors(ref, t).normalize();
    b.crossVectors(t, n).normalize();
    const grooves = segs >= 12 ? (1 - u) * (0.045 * Math.sin(s * 2.6) + 0.026 * Math.sin(s * 1.2)) : 0;
    const r = radius(u) * (1 + grooves);
    const k = Math.pow(u, 1.4);
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * TAU;
      pos.push(
        p.x + (n.x * Math.cos(a) + b.x * Math.sin(a)) * r,
        p.y + (n.y * Math.cos(a) + b.y * Math.sin(a)) * r,
        p.z + (n.z * Math.cos(a) + b.z * Math.sin(a)) * r,
      );
      const stain = 1 + grooves * 2 + (hash(j * 4.6) - 0.5) * 0.13 * (1 - u);
      col.push(lerp(c0[0], c1[0], k) * stain, lerp(c0[1], c1[1], k) * stain, lerp(c0[2], c1[2], k) * stain);
    }
  }
  for (let s = 0; s < segs; s++) {
    for (let j = 0; j < radial; j++) {
      const a = s * radial + j, a1 = s * radial + (j + 1) % radial;
      idx.push(a, a + radial, a1, a1, a + radial, a1 + radial);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return finish(geo, c0, 0);
}

/** Straight spike from `base` along `dir`. */
function spike(base, dir, len, r, opts) {
  const d = dir.clone().normalize();
  return horn((t) => base.clone().addScaledVector(d, len * t), (t) => r * Math.pow(1 - t, 0.85) + 0.012, { segs: 5, radial: 6, ...opts });
}

/** A swept-back dorsal blade in the (y up, z back) plane, unit sized. */
export function bladeGeometry() {
  const outline = [[-0.5, 0], [-0.32, 0.4], [0.08, 0.78], [0.72, 1.0], [0.44, 0.52], [0.48, 0.22], [0.52, 0]];
  const ridge = [[0.0, 0.15], [0.22, 0.56]];
  const pos = [], col = [];
  const push = (x, y, z, k) => {
    pos.push(x, y, z);
    col.push(lerp(C_HORN0[0], C_HORN1[0], k), lerp(C_HORN0[1], C_HORN1[1], k), lerp(C_HORN0[2], C_HORN1[2], k));
  };
  for (const sx of [1, -1]) {
    for (let i = 0; i < outline.length - 1; i++) {
      const a = outline[i], b = outline[i + 1];
      const r = ridge[i < 3 ? 0 : 1];
      const tri = sx > 0 ? [r, a, b] : [r, b, a];
      for (const v of tri) {
        const isRidge = v === r;
        push(isRidge ? sx * 0.5 : 0, v[1], v[0], Math.pow(v[1], 2.2) * 0.55);
      }
    }
    // The gap between the two ridge points.
    const tri = sx > 0 ? [ridge[0], outline[3], ridge[1]] : [ridge[0], ridge[1], outline[3]];
    for (const v of tri) push(v === outline[3] ? 0 : sx * 0.5, v[1], v[0], Math.pow(v[1], 2.2) * 0.55);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return finish(geo, C_HORN0, 0);
}

/* ── the skull ───────────────────────────────────────────────────────── */

const SKULL_KEYS = [   // z, half-width, top, bottom (upper skull only)
  [-2.9, 1.15, 1.05, -1.15],
  [-2.2, 1.55, 1.40, -1.25],
  [-1.2, 1.90, 1.62, -1.05],
  [-0.3, 1.74, 1.50, -0.50],
  [0.6, 1.36, 1.05, -0.34],
  [1.6, 1.08, 0.80, -0.30],
  [2.6, 0.94, 0.70, -0.28],
  [3.3, 0.80, 0.62, -0.25],
  [3.75, 0.50, 0.36, -0.20],
  [3.95, 0.16, 0.10, -0.08],
];
const JAW_KEYS = [     // z, half-width, depth
  [-1.6, 1.30, 0.70],
  [-1.2, 1.50, 0.95],
  [-0.2, 1.36, 0.88],
  [0.8, 1.06, 0.66],
  [1.8, 0.86, 0.54],
  [2.8, 0.72, 0.48],
  [3.4, 0.52, 0.40],
  [3.7, 0.16, 0.14],
];
const JAW_TOP = -0.36;
export const JAW_PIVOT = new THREE.Vector3(0, -0.42, -1.25);

function skullShape(z, c, s) {
  const w = keyed(SKULL_KEYS, z, 1);
  const top = keyed(SKULL_KEYS, z, 2);
  const bot = keyed(SKULL_KEYS, z, 3);
  let x = w * spow(c, 0.82);
  let y = s > 0 ? top * Math.pow(s, 0.72) : bot * Math.pow(-s, 0.62);
  const ac = Math.abs(c);
  if (s > 0) {
    // Brow ridge: a heavy shelf over each eye, running back into the horn base.
    const brow = gauss((z + 0.1) / 1.1) * gauss((ac - 0.70) / 0.2);
    y += brow * 0.36; x += Math.sign(c) * brow * 0.2;
    // Eye socket: a hollow under the shelf.
    const sock = gauss((z - 0.42) / 0.5) * gauss((s - 0.36) / 0.2) * smoothstep(0.5, 0.85, ac);
    x -= Math.sign(c) * sock * 0.3;
    // Dished muzzle with a raised nasal crest and flared nostrils.
    y -= gauss((z - 1.5) / 0.9) * gauss(ac / 0.75) * 0.12;
    y += gauss(ac / 0.22) * smoothstep(0.6, 2.2, z) * 0.1;
    y += gauss((z - 3.25) / 0.3) * gauss((ac - 0.55) / 0.22) * 0.13;
  }
  // Jaw muscle bulging behind the cheek.
  x += Math.sign(c) * gauss((z + 1.3) / 0.8) * gauss((s + 0.25) / 0.5) * 0.18;
  return [x, y];
}

function jawShape(z, c, s) {
  const w = keyed(JAW_KEYS, z, 1);
  const dep = keyed(JAW_KEYS, z, 2);
  const x = w * spow(c, 0.8);
  const y = s > 0 ? JAW_TOP + 0.05 * s : JAW_TOP - dep * Math.pow(-s, 0.75);
  return [x, y];
}

function stations(a, b, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(lerp(a, b, t * t * (3 - 2 * t) * 0.35 + t * 0.65));
  }
  return out;
}

export function buildSkull() {
  const parts = [];
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  parts.push(loft(stations(-2.9, 3.95, 30), skullShape, 28, { uvScale: 1 / 3.4 }));

  for (const s of [-1, 1]) {
    // Main horns: sweep back, out, then lift at the tips.
    parts.push(horn(
      (t) => V(s * (1.05 + 0.75 * t + 1.25 * t * t), 1.2 + 0.55 * t + 2.5 * Math.pow(t, 2.3), -1.45 - 7.4 * t + 1.1 * t * t),
      (t) => 0.56 * Math.pow(1 - t, 0.8) + 0.02, { segs: 18, radial: 8 },
    ));
    // Lower horns from behind the jaw hinge.
    parts.push(horn(
      (t) => V(s * (1.62 + 1.5 * t + 0.4 * t * t), 0.1 - 0.55 * t + 1.25 * t * t, -1.75 - 4.3 * t),
      (t) => 0.36 * Math.pow(1 - t, 0.8) + 0.02, { segs: 12, radial: 7 },
    ));
    // Cheek spikes along the jaw flare.
    for (let i = 0; i < 3; i++) {
      parts.push(spike(V(s * (1.74 - i * 0.12), -0.42 - i * 0.05, -0.9 + i * 0.62), V(s * 0.9, -0.42, -0.75), 1.5 - i * 0.32, 0.2 - i * 0.03));
    }
    // Brow spikes over the eye.
    for (let i = 0; i < 2; i++) {
      parts.push(spike(V(s * (1.3 - i * 0.12), 1.34 - i * 0.14, -0.55 + i * 0.6), V(s * 0.5, 0.75, -0.85), 0.95 - i * 0.25, 0.15));
    }
    // Upper teeth: fangs up front, shrinking back along the lip.
    for (let i = 0; i < 9; i++) {
      const z = 3.5 - i * 0.37;
      const w = keyed(SKULL_KEYS, z, 1);
      const len = (i === 1 ? 0.95 : i === 3 ? 0.72 : 0.36 + 0.2 * hash(i * 3.1)) * (1 - i * 0.03);
      parts.push(spike(V(s * w * 0.9, keyed(SKULL_KEYS, z, 3) + 0.1, z), V(s * 0.08, -1, 0.1), len, 0.11 + len * 0.05,
        { c0: C_TOOTH0, c1: C_TOOTH1 }));
    }
  }
  // Nasal horn and a short crest down the back of the skull.
  parts.push(horn((t) => V(0, 0.72 + 1.0 * t, 2.95 - 0.5 * t * t), (t) => 0.2 * Math.pow(1 - t, 0.8) + 0.015, { segs: 6, radial: 6 }));
  const blade = bladeGeometry();
  for (let i = 0; i < 3; i++) {
    const b = blade.clone();
    const h = 0.75 + i * 0.3;
    b.scale(0.2, h, h * 0.9);
    b.rotateY(Math.PI);                    // sweep toward the tail (−z here)
    b.translate(0, 1.5 - i * 0.12, -0.9 - i * 0.72);
    parts.push(b);
  }
  // Mouth lining: a dark palate so an open jaw shows a throat, not daylight.
  const palate = loft(stations(-1.4, 3.3, 8), (z, c, s) => {
    const w = keyed(SKULL_KEYS, z, 1) * 0.8;
    return [w * c, -0.28 + 0.12 * Math.max(0, s) - 0.02 * Math.min(0, s)];
  }, 10, { color: C_MOUTH, skin: 0 });
  parts.push(palate);

  const geo = BGU.mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  blade.dispose();
  return geo;
}

export function buildJaw() {
  const parts = [];
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  parts.push(loft(stations(-1.6, 3.7, 20), jawShape, 22, { uvScale: 1 / 3.4 }));
  for (const s of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const z = 3.25 - i * 0.4;
      const w = keyed(JAW_KEYS, z, 1);
      const len = (i === 0 ? 0.7 : i === 2 ? 0.6 : 0.3 + 0.16 * hash(i * 5.7));
      parts.push(spike(V(s * w * 0.86, JAW_TOP - 0.04, z), V(s * 0.06, 1, 0.08), len, 0.1 + len * 0.05,
        { c0: C_TOOTH0, c1: C_TOOTH1 }));
    }
    // Chin barbs.
    for (let i = 0; i < 2; i++) {
      parts.push(spike(V(s * (0.55 + i * 0.35), JAW_TOP - 0.75, 0.2 - i * 0.8), V(s * 0.35, -0.8, -0.7), 0.95 - i * 0.2, 0.13));
    }
  }
  // Tongue-coloured floor.
  parts.push(loft(stations(-1.3, 3.2, 8), (z, c, s) => {
    const w = keyed(JAW_KEYS, z, 1) * 0.78;
    return [w * c, JAW_TOP + 0.07 + 0.04 * s];
  }, 10, { color: C_MOUTH, skin: 0 }));
  const geo = BGU.mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  geo.translate(-JAW_PIVOT.x, -JAW_PIVOT.y, -JAW_PIVOT.z);
  return geo;
}

/* ── limbs ───────────────────────────────────────────────────────────── */

export const THIGH_LEN = 4.4, SHIN_LEN = 4.0;
/** When standing, the soles sit this far (× scale) below pose.position. */
export const FOOT_DROP = 2.0;
export const STAND_LIFT = 7.3;

export function buildLegParts() {
  // Limbs hang along local −Y; loft runs along z, so build then rotate.
  const down = (g) => g.rotateX(Math.PI / 2);   // +z → −y
  const thighK = [[-0.9, 0.9, 1.3], [0.0, 1.5, 2.25], [1.3, 1.45, 2.1], [2.8, 0.95, 1.25], [3.9, 0.66, 0.78], [4.6, 0.6, 0.66]];
  const thigh = down(loft(stations(-0.9, 4.6, 12), (z, c, s) => {
    const rx = keyed(thighK, z, 1), rz = keyed(thighK, z, 2);
    // After the rotation, section y becomes the fore-aft axis: muscle sits behind.
    return [rx * spow(c, 0.9), rz * spow(s, 0.9) * (s > 0 ? 0.8 : 1.15)];
  }, 16));
  const shinK = [[-0.3, 0.62, 0.72], [0.7, 0.7, 0.86], [2.0, 0.46, 0.52], [3.3, 0.36, 0.4], [4.1, 0.44, 0.5]];
  const shin = down(loft(stations(-0.3, 4.1, 10), (z, c, s) => {
    const rx = keyed(shinK, z, 1), rz = keyed(shinK, z, 2);
    return [rx * c, rz * s * (s > 0 ? 0.8 : 1.2)];
  }, 12));

  // Foot: local +z is the toe direction, −y the sole.
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const foot = [];
  foot.push(loft(stations(-0.7, 1.0, 6), (z, c, s) => {
    const r = 0.62 * Math.sqrt(Math.max(0.05, 1 - Math.pow((z - 0.15) / 0.95, 2)));
    return [r * 1.25 * c, r * 0.62 * s - 0.1];
  }, 12));
  const toes = [[-0.5, 0.42], [0, 0], [0.5, -0.42]];
  for (const [x, yaw] of toes) {
    const dir = V(Math.sin(-yaw), 0, Math.cos(yaw));
    const base = V(x * 0.9, -0.12, 0.55);
    // toe
    foot.push(horn((t) => base.clone().addScaledVector(dir, 1.5 * t).add(V(0, 0.22 * Math.sin(t * Math.PI), 0)),
      (t) => 0.27 - 0.07 * t, { segs: 5, radial: 7, c0: C_FLANK, c1: C_FLANK }));
    // claw: hooks down
    const cb = base.clone().addScaledVector(dir, 1.45);
    foot.push(horn((t) => cb.clone().addScaledVector(dir, 1.05 * t).add(V(0, 0.2 * t - 0.75 * t * t, 0)),
      (t) => 0.2 * Math.pow(1 - t, 0.8) + 0.012, { segs: 7, radial: 6, c0: C_CLAW, c1: [0.09, 0.08, 0.07] }));
  }
  // Rear dewclaw.
  foot.push(horn((t) => V(0, -0.05 + 0.1 * t - 0.5 * t * t, -0.5 - 1.1 * t),
    (t) => 0.2 * Math.pow(1 - t, 0.8) + 0.012, { segs: 6, radial: 6, c0: C_CLAW, c1: [0.09, 0.08, 0.07] }));
  const footGeo = BGU.mergeGeometries(foot);
  foot.forEach((p) => p.dispose());
  return { thigh, shin, foot: footGeo };
}

export function buildSpade() {
  // Local +z runs off the end of the tail.
  const K = [[0, 0.16, 0.16], [0.8, 0.4, 0.24], [2.4, 2.0, 0.3], [3.6, 2.35, 0.26], [5.4, 1.2, 0.16], [7.2, 0.05, 0.04]];
  return loft(stations(0, 7.2, 14), (z, c, s) => {
    const w = keyed(K, z, 1), h = keyed(K, z, 2);
    return [w * spow(c, 1.5), h * spow(s, 0.8) * (1 + 0.6 * gauss(c / 0.3))];
  }, 14, { color: C_HORN0, skin: 0.3 });
}

/** Amber eyes with a vertical slit pupil, painted into vertex colours. */
export function buildEyes() {
  const parts = [];
  for (const sx of [-1, 1]) {
    const g = new THREE.SphereGeometry(0.17, 28, 18);
    const p = g.attributes.position;
    const col = new Float32Array(p.count * 3);
    const out = new THREE.Vector3(sx, 0.12, 0.3).normalize();
    const irisX = new THREE.Vector3().crossVectors(out, new THREE.Vector3(0, 1, 0)).normalize();
    const irisY = new THREE.Vector3().crossVectors(irisX, out);
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).normalize();
      const facing = v.dot(out);
      const x = v.dot(irisX), y = v.dot(irisY);
      const slitWidth = 0.16 * Math.sqrt(Math.max(0, 1 - (y / 0.86) ** 2));
      const pupil = smoothstep(0, 0.065, slitWidth - Math.abs(x)) * smoothstep(0.35, 0.56, facing);
      const theta = Math.atan2(y, x);
      const fibers = 0.8 + 0.12 * Math.cos(theta * 19 + facing * 8) + 0.08 * Math.sin(theta * 31);
      const iris = (1 - pupil) * smoothstep(0.18, 0.75, facing) * fibers;
      const amber = smoothstep(0.28, 0.92, facing);
      col[i * 3] = 0.018 + 0.68 * iris;
      col[i * 3 + 1] = 0.009 + (0.13 + 0.29 * amber) * iris;
      col[i * 3 + 2] = 0.002 + 0.038 * iris;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.translate(sx * 1.13, 0.56, 0.42);
    parts.push(g);
  }
  return BGU.mergeGeometries(parts);
}
