/**
 * Modular building blocks.
 *
 * Every structure in the realm is assembled from these, then merged per-material
 * so a whole castle costs ~4 draw calls. Each helper returns a plain
 * BufferGeometry already positioned in the structure's local space.
 *
 * The `damage` parameter runs through most of them: it randomly deletes blocks,
 * slumps courses and knocks the tops off things. That single knob is what turns
 * a tidy procedural fort into a ruin.
 */
import * as THREE from 'three';
import * as BGU from 'three/addons/utils/BufferGeometryUtils.js';
import { TAU, clamp } from '../utils/MathX.js';

export const box = (w, h, d, x = 0, y = 0, z = 0, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
};

/** A course of individually-jittered blocks — reads as masonry, not a slab. */
export function blockWall(length, wHeight, thickness, {
  blockW = 3.2, blockH = 1.6, rng = Math.random, damage = 0, jitter = 0.12, taper = 0,
} = {}) {
  const parts = [];
  const courses = Math.max(1, Math.round(wHeight / blockH));
  const courseH = wHeight / courses;
  for (let c = 0; c < courses; c++) {
    const y = (c + 0.5) * courseH;
    const t = c / courses;
    const weathering = damage * clamp((t - 0.30) / 0.70, 0, 1);
    // A half block starts alternating courses. Clip at the ends instead of
    // clamping centres, which used to stack two blocks in the same position.
    const start = -length / 2 - (c % 2) * blockW * 0.5;
    for (let edge = start; edge < length / 2 - 0.02; edge += blockW) {
      const left = Math.max(-length / 2, edge);
      const right = Math.min(length / 2, edge + blockW);
      const x = (left + right) * 0.5;
      if (right - left < 0.12 || rng() < weathering * (0.7 + 0.45 * Math.abs(2 * x / length))) continue;
      const width = right - left - 0.045;
      const th = thickness * (1 - taper * t);
      const g = new THREE.BoxGeometry(width, courseH - 0.045, th);
      // Each geometric block shows one dressed face with a different patch
      // of the stone grain. The joint itself is the space between the blocks.
      const uv = g.attributes.uv;
      const u = (Math.floor(rng() * 4) + (c % 2) * 0.5) * 0.25 + 0.015;
      const v = Math.floor(rng() * 6) / 6 + 0.012;
      for (let j = 0; j < uv.count; j++) uv.setXY(j, u + uv.getX(j) * 0.215, v + uv.getY(j) * 0.142);
      g.rotateZ((rng() - 0.5) * weathering * 0.045);
      g.translate(x, y, (rng() - 0.5) * jitter * 1.4);
      parts.push(g);
    }
  }
  return parts;
}

export function crenellations(length, thickness, y, { merlon = 1.9, gap = 1.5, rng = Math.random, damage = 0 } = {}) {
  const parts = [];
  const step = merlon + gap;
  const n = Math.floor(length / step);
  for (let i = 0; i <= n; i++) {
    if (rng() < damage * 0.8) continue;
    const x = -length / 2 + i * step + merlon / 2;
    parts.push(box(merlon, 1.7 + rng() * 0.3, thickness * 0.85, x, y + 0.85, 0));
  }
  return parts;
}

function turretRoof(radius, base, height, sides) {
  const positions = [], normals = [], uvs = [], indices = [];
  const repeats = Math.max(2, Math.round(TAU * radius / 7));
  const slopeLength = Math.hypot(radius, height);
  const add = (x, y, z, nx, ny, nz, u, v) => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
  };
  for (let i = 0; i < sides; i++) {
    const t0 = i / sides, t1 = (i + 1) / sides;
    const a0 = t0 * TAU, a1 = t1 * TAU, mid = (a0 + a1) * 0.5;
    const x0 = Math.sin(a0), z0 = Math.cos(a0);
    const x1 = Math.sin(a1), z1 = Math.cos(a1);
    const radial = height / slopeLength, up = radius / slopeLength;
    const j = positions.length / 3;
    add(x0 * radius, base, z0 * radius, x0 * radial, up, z0 * radial, t0 * repeats, 0);
    add(x1 * radius, base, z1 * radius, x1 * radial, up, z1 * radial, t1 * repeats, 0);
    add(0, base + height, 0, Math.sin(mid) * radial, up, Math.cos(mid) * radial,
      (t0 + t1) * 0.5 * repeats, slopeLength / 5);
    add(x0 * radius, base, z0 * radius, 0, -1, 0, x0 * 0.5 + 0.5, z0 * 0.5 + 0.5);
    add(x1 * radius, base, z1 * radius, 0, -1, 0, x1 * 0.5 + 0.5, z1 * 0.5 + 0.5);
    add(0, base, 0, 0, -1, 0, 0.5, 0.5);
    indices.push(j, j + 1, j + 2, j + 4, j + 3, j + 5);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/** Round tower: tapered drum, string course, machicolation ring, conical roof. */
export function tower(radius, h, {
  segments = 12, rng = Math.random, damage = 0, roof = true, crenel = true, taper = 0.86,
} = {}) {
  const parts = [];
  const roofParts = [];
  const drumH = h * (1 - damage * 0.35 * rng());
  const drum = new THREE.CylinderGeometry(radius * taper, radius, drumH, segments, Math.max(2, Math.round(drumH / 4)));
  const uv = drum.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(TAU * radius / 8)), uv.getY(i) * drumH / 5.5);
  }
  drum.translate(0, drumH / 2, 0);
  parts.push(drum);

  const ring = new THREE.CylinderGeometry(radius * taper * 1.14, radius * taper * 1.06, 1.1, segments, 1);
  ring.translate(0, drumH - 0.6, 0);
  parts.push(ring);

  const roofed = roof && damage < 0.5;
  if (crenel && !roofed) {
    const n = Math.max(6, Math.round(segments * 1.4));
    for (let i = 0; i < n; i++) {
      if (rng() < damage) continue;
      const a = (i / n) * TAU;
      const r = radius * taper * 1.05;
      const m = box(1.5, 1.8, 1.0, Math.cos(a) * r, drumH + 0.9, Math.sin(a) * r, -a);
      parts.push(m);
    }
  }

  if (roofed) {
    const rh = radius * 2.1;
    // One uninterrupted slope per side, with a sealed soffit under the eave.
    roofParts.push(turretRoof(radius * 1.24, drumH - 0.18, rh, Math.max(18, segments)));
    const finial = new THREE.CylinderGeometry(0.12, 0.12, 3, 5);
    finial.translate(0, drumH - 0.18 + rh + 1.4, 0);
    parts.push(finial);
  }
  return { parts, roofParts, height: drumH };
}

/** Voussoir arch — real wedge blocks, so lighting reads correctly in the vault. */
export function arch(span, rise, thickness, { blocks = 13, depth = 3, rng = Math.random } = {}) {
  const parts = [];
  for (let i = 0; i < blocks; i++) {
    const t = (i + 0.5) / blocks;
    const a = Math.PI * t;
    const r = span / 2;
    const x = -Math.cos(a) * r;
    const y = Math.sin(a) * rise;
    const w = (Math.PI * r) / blocks * 1.12;
    const g = new THREE.BoxGeometry(w, thickness, depth);
    g.rotateZ(a - Math.PI / 2);
    g.translate(x, y, 0);
    parts.push(g);
  }
  return parts;
}

/** Fluted column with base and capital. */
export function column(radius, h, { flutes = 12, rng = Math.random, broken = 0 } = {}) {
  const parts = [];
  const use = h * (1 - broken);
  const shaft = new THREE.CylinderGeometry(radius * 0.86, radius, use, flutes, Math.max(2, Math.round(use / 3)));
  shaft.translate(0, use / 2, 0);
  parts.push(shaft);
  parts.push(box(radius * 2.6, 0.9, radius * 2.6, 0, 0.45, 0));
  if (broken < 0.05) {
    parts.push(box(radius * 2.4, 0.8, radius * 2.4, 0, use + 0.4, 0));
    parts.push(box(radius * 2.9, 0.5, radius * 2.9, 0, use + 1.05, 0));
  } else {
    // Fracture: a tilted stub sitting on the break.
    const stub = new THREE.CylinderGeometry(radius * 0.8, radius * 0.9, 1.6, flutes, 1);
    stub.rotateZ((rng() - 0.5) * 0.5);
    stub.translate((rng() - 0.5) * 0.6, use + 0.7, (rng() - 0.5) * 0.6);
    parts.push(stub);
  }
  return parts;
}

/** Gabled roof as a prism, optionally hipped. */
export function roofPrism(w, d, h, { overhang = 0.5, ridgeShift = 0, openEnds = false } = {}) {
  const W = w / 2 + overhang, D = d / 2 + overhang;
  const corners = [
    [-W, 0, -D], [W, 0, -D], [W, 0, D], [-W, 0, D],
    [-W + ridgeShift, h, 0], [W + ridgeShift, h, 0],
  ];
  // Each face has its own ridge/eave normals and UVs. Both slopes shed tiles
  // from ridge to gutter and neither gable has a singular texture basis.
  const faces = [[0, 4, 5, 1], [3, 2, 5, 4], [0, 3, 4], [1, 5, 2], [0, 1, 2, 3]];
  const positions = [], uv = [], indices = [];
  faces.forEach((face, side) => {
    if (openEnds && (side === 2 || side === 3)) return;
    const start = positions.length / 3;
    for (const i of face) {
      const [x, y, z] = corners[i];
      positions.push(x, y, z);
      if (side < 2) uv.push((x + W) / (2 * W), y / h);
      else if (side < 4) uv.push((z + D) / (2 * D), y / h);
      else uv.push((x + W) / (2 * W), (z + D) / (2 * D));
    }
    indices.push(start, start + 1, start + 2);
    if (face.length === 4) indices.push(start, start + 2, start + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

export function stairs(width, rise, run, steps, { rng = Math.random } = {}) {
  const parts = [];
  for (let i = 0; i < steps; i++) {
    parts.push(box(width, rise, run, 0, rise * (i + 0.5), -run * i));
  }
  return parts;
}

/** Merge with a guard: mergeGeometries throws on an empty list. */
export function mergeSafe(parts) {
  const clean = parts.filter(Boolean);
  if (!clean.length) return null;
  const merged = BGU.mergeGeometries(clean, false);
  clean.forEach((g) => g.dispose());
  if (merged) { merged.computeBoundingSphere(); merged.computeBoundingBox(); }
  return merged;
}

/** Build a mesh from parts, or null. */
export function meshFrom(parts, material, { cast = true, receive = true, name = '' } = {}) {
  const geo = mergeSafe(parts);
  if (!geo) return null;
  const m = new THREE.Mesh(geo, material);
  m.castShadow = cast;
  m.receiveShadow = receive;
  if (name) m.name = name;
  return m;
}
