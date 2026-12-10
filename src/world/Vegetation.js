/**
 * Vegetation: the ash-forest and the grass.
 *
 * LOD & culling strategy — the forest is diced into a 3×3 grid of tiles. Each
 * tile owns two InstancedMeshes (detailed / reduced) and swaps between them on
 * camera distance, then hides entirely past the far plane. Three's own frustum
 * culling then works *per tile* instead of all-or-nothing on one giant mesh, so
 * standing in the village doesn't pay for the trees behind the volcano.
 *
 * Every trunk, frond and blade carries an `aFlex` attribute (0 at the root, 1
 * at the tip) which the shared wind shader uses — one gust field, thousands of
 * plants, all in phase.
 */
import * as THREE from 'three';
import * as BGU from 'three/addons/utils/BufferGeometryUtils.js';
import { makeRng, noise } from '../utils/Noise.js';
import { scatterPoints, TAU, clamp, smoothstep } from '../utils/MathX.js';
import { G } from '../materials/GlobalUniforms.js';
import { injectWind } from '../materials/MaterialLibrary.js';
import { height, canPlant, isOnWater, lavaProximity, WORLD, VILLAGE_LANES, normalAt } from './Heightfield.js';

/* ── geometry factories ───────────────────────────────────────────────── */

/** Add an aFlex attribute: 0 at `base` height, 1 at `tip`. */
function flex(geo, base, tip, power = 1.35) {
  const p = geo.attributes.position;
  const f = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) - base) / (tip - base || 1), 0, 1);
    f[i] = Math.pow(t, power);
  }
  geo.setAttribute('aFlex', new THREE.BufferAttribute(f, 1));
  return geo;
}

function tint(geo, color, variance = 0.12, rng = Math.random) {
  const p = geo.attributes.position;
  const c = new Float32Array(p.count * 3);
  const base = new THREE.Color(color);
  const tmp = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const v = 1 + (rng() - 0.5) * variance * 2;
    // Darken toward the interior of the canopy.
    const shade = 0.72 + clamp(p.getY(i) / 24, 0, 1) * 0.5;
    tmp.copy(base).multiplyScalar(v * shade);
    c[i * 3] = tmp.r; c[i * 3 + 1] = tmp.g; c[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

/** The same main boughs shape both levels of detail. Near trees add smaller sprays. */
function canopyCards(h, width, species, detail, rng) {
  const parts = [];
  const addCard = (w, len, x, y, z, pitch, yaw, segments = 1) => {
    const g = new THREE.PlaneGeometry(w, len, 1, segments);
    const uv = g.attributes.uv;
    for (let v = 0; v < uv.count; v++) uv.setX(v, (uv.getX(v) + species) * 0.25);
    g.translate(0, len * 0.5, 0);
    g.rotateZ(pitch);
    g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g);
  };
  if (species === 0) {
    // Bluefall-style whorls. Individual sprays overlap within a bough
    // and leave irregular gaps between tiers.
    const phase = rng() * TAU;
    const frond = (reach, breadth, rootY, tipY, azimuth, twist, start = 0) => {
      const branch = new THREE.PlaneGeometry(1, 1, detail ? 2 : 1, 2);
      const vertices = branch.attributes.position, uv = branch.attributes.uv;
      for (let v = 0; v < vertices.count; v++) {
        const u = uv.getY(v), side = vertices.getX(v) * 2;
        const spread = (0.24 + 0.76 * Math.sin(Math.PI * u)) * breadth;
        const y = rootY + tipY * u - Math.sin(Math.PI * u) * reach * 0.13
          - Math.abs(side) * spread * 0.23 + side * spread * twist;
        vertices.setXYZ(v, start + reach * u, y, side * spread * 0.5);
        uv.setX(v, 0.505 + uv.getX(v) * 0.490);
      }
      branch.rotateY(azimuth);
      parts.push(branch);
    };
    const tiers = 9;
    for (let ring = 0; ring < tiers; ring++) {
      const t = (ring + 0.27) / tiers;
      const count = ring < 5 ? 5 : 4;
      for (let i = 0; i < count; i++) {
        const reach = width * (0.62 - t * 0.56) * (0.62 + rng() * 0.61);
        const breadth = reach * (0.49 + rng() * 0.23);
        const azimuth = phase + ring * 2.39996 + i * TAU / count + (rng() - 0.5) * 0.47;
        const root = h * (0.20 + 0.76 * t) + (rng() - 0.5) * h * 0.075;
        const tip = reach * (-0.27 + t * 0.64 + (rng() - 0.5) * 0.35);
        const twist = (rng() - 0.5) * 0.74;
        if (detail || i !== count - 1) frond(reach, breadth, root, tip, azimuth, twist);
        if (ring < 5 && i % 2 === 0) {
          const offshootTwist = (rng() - 0.5) * 1.16;
          if (detail) frond(reach * 0.69, breadth * 0.70, root + tip * 0.26,
            tip * 0.65 + reach * 0.075, azimuth + (i === 2 ? -0.31 : 0.29), offshootTwist, reach * 0.24);
        }
      }
    }
    addCard(width * 0.17, h * 0.31, 0, h * 0.74, 0, 0, phase);
    addCard(width * 0.17, h * 0.31, 0, h * 0.74, 0, 0, phase + Math.PI / 2);
  } else {
    for (let i = 0; i < 3; i++) addCard(width * 0.83, h, 0, 0, 0, 0, i * Math.PI / 3);
    if (detail) {
      for (let i = 0; i < 8; i++) {
        const a = i * 2.39996;
        const r = width * (0.12 + rng() * 0.14);
        addCard(width * 0.48, h * 0.54, Math.cos(a) * r, h * (0.23 + rng() * 0.21),
          Math.sin(a) * r, (rng() - 0.5) * 0.65, -a);
      }
    }
  }
  const geo = BGU.mergeGeometries(parts);
  parts.forEach(g => g.dispose());
  // Light the crown volume consistently across card intersections and as the
  // camera crosses a card. Needle clumps have no meaningful front/back side.
  const p = geo.attributes.position, n = geo.attributes.normal;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i) / width, 0.34 + p.getY(i) / h * 0.40, p.getZ(i) / width).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  return tint(flex(geo, 0, h), 0xffffff, 0.06, rng);
}

/** Conifer: tapered trunk + stacked skirts. `detail` drives segment counts. */
function buildConifer(rng, detail = 1) {
  const h = 16 + rng() * 16;
  const radial = detail ? 8 : 5;
  const trunkR = 0.16 + h * 0.015;

  const trunkParts = [];
  const trunk = new THREE.CylinderGeometry(trunkR * 0.09, trunkR, h, radial, detail ? 3 : 1);
  trunk.translate(0, h / 2, 0);
  // Extend the bark below the analytic ground on eroded slopes.
  const p = trunk.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 0.01) p.setY(i, -3.5);
  // Lean the whole tree slightly — perfectly vertical forests look CG.
  const lean = (rng() - 0.5) * 0.16;
  const crownRng = makeRng(Math.floor(rng() * 0x100000000));
  trunkParts.push(trunk);

  if (detail) {
    const branches = 3 + Math.floor(rng() * 3);
    for (let i = 0; i < branches; i++) {
      const t = 0.35 + rng() * 0.5;
      const bl = (2.0 + rng() * 2.6) * (1.1 - t * 0.55);
      const b = new THREE.CylinderGeometry(0.10, 0.22, bl, 4, 1);
      b.translate(0, bl / 2, 0);
      b.rotateZ(Math.PI * (0.28 + rng() * 0.16) * (rng() > 0.5 ? 1 : -1));
      b.rotateY(rng() * TAU);
      b.translate(0, h * t, 0);
      trunkParts.push(b);
    }
  }

  const trunkGeo = flex(BGU.mergeGeometries(trunkParts), 0, h, 2.2);
  const leafGeo = canopyCards(h * 1.07, h * 0.67, 0, detail, crownRng);
  trunkGeo.rotateZ(lean);
  leafGeo.rotateZ(lean);
  trunkParts.forEach(g => g.dispose());
  return { trunkGeo, leafGeo, height: h };
}

/**
 * Charred snag — no canopy, for the scorched ground near the lava.
 * A fire-killed tree keeps a flared, split base, loses its crown to a jagged
 * break, and holds a few short stubs that still angle upward the way the
 * living limbs grew. Straight perpendicular sticks read as fence posts.
 */
function buildSnag(rng) {
  const h = 7 + rng() * 13;
  const broken = rng() < 0.55;
  const parts = [];
  // Trunk in three slightly kinked segments so the silhouette is never a dowel.
  const segs = 3;
  let x = 0, z = 0, y = 0, r0 = 0.62 + rng() * 0.32;
  for (let k = 0; k < segs; k++) {
    const len = h / segs * (0.85 + rng() * 0.3);
    const r1 = r0 * (k === segs - 1 ? (broken ? 0.55 : 0.12) : 0.72);
    const c = new THREE.CylinderGeometry(r1, r0, len, 7, 2, false);
    const kx = (rng() - 0.5) * 0.16, kz = (rng() - 0.5) * 0.16;
    c.translate(0, len / 2, 0);
    c.rotateX(kz); c.rotateZ(kx);
    c.translate(x, y, z);
    parts.push(c);
    x += Math.sin(kx) * -len; z += Math.sin(kz) * len; y += len * 0.98;
    r0 = r1;
  }
  // Flared root buttresses.
  for (let i = 0; i < 4; i++) {
    const b = new THREE.ConeGeometry(0.5 + rng() * 0.25, 1.6 + rng(), 4, 1);
    b.translate(0, 0.6, 0);
    b.rotateZ(0.5);
    b.rotateY(i * TAU / 4 + rng() * 0.6);
    parts.push(b);
  }
  // Upward-angled stubs, shorter and thinner toward the top.
  const n = 3 + Math.floor(rng() * 4);
  for (let i = 0; i < n; i++) {
    const at = 0.35 + rng() * 0.55;
    const bl = (1.2 + rng() * 3.6) * (1.15 - at * 0.6);
    const b = new THREE.CylinderGeometry(0.03, 0.16 + rng() * 0.08, bl, 4, 1);
    b.translate(0, bl / 2, 0);
    b.rotateZ((0.45 + rng() * 0.5) * (rng() > 0.5 ? 1 : -1));
    b.rotateY(rng() * TAU);
    b.translate(x * at, h * at, z * at);
    parts.push(b);
  }
  // Squash the cross-section a little: burnt trunks split and check.
  const geo = BGU.mergeGeometries(parts);
  geo.scale(1, 1, 0.82 + rng() * 0.18);
  geo.computeVertexNormals();
  flex(geo, 0, h, 2.0);
  parts.forEach((g) => g.dispose());
  return geo;
}

/** Broadleaf: a gnarled trunk with blobby foliage clusters. */
function buildBroadleaf(rng, detail = 1) {
  const h = 12 + rng() * 12;
  const radial = detail ? 7 : 5;
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.34, 0.9, h * 0.62, radial, detail ? 3 : 1);
  trunk.translate(0, h * 0.31, 0);
  parts.push(trunk);

  const trunkGeo = flex(BGU.mergeGeometries(parts), 0, h, 2.4);
  const leafGeo = canopyCards(h, h * 0.88, 1, detail, rng);
  parts.forEach(g => g.dispose());
  return { trunkGeo, leafGeo, height: h };
}

/* ── forest ───────────────────────────────────────────────────────────── */

const TILE_DIV = 3;

export class Forest {
  constructor(materials, settings, plots = []) {
    this.group = new THREE.Group();
    this.group.name = 'Forest';
    this.settings = settings;
    this.tiles = [];

    const rng = makeRng(4242);
    const trunkMat = materials.get('trunk');
    const leafMat = materials.get('foliage');
    const barkMat = materials.get('woodDark');
    if (!leafMat.userData.crownNormals) {
      const windCompile = leafMat.onBeforeCompile;
      leafMat.onBeforeCompile = (shader, renderer) => {
        windCompile(shader, renderer);
        shader.uniforms.uFoliageSunDir = G.uSunDir;
        shader.uniforms.uFoliageSunColor = G.uSunColor;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
            uniform vec3 uFoliageSunDir;
            uniform vec3 uFoliageSunColor;
          `)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            vec3 incoming = normalize(mat3(viewMatrix) * uFoliageSunDir);
            float transmitted = pow(max(0.0, dot(normalize(vViewPosition), -incoming)), 3.0);
            float daylight = smoothstep(0.0, 0.75, length(uFoliageSunColor));
            totalEmissiveRadiance += diffuseColor.rgb * daylight * vec3(0.14, 0.18, 0.13);
            totalEmissiveRadiance += diffuseColor.rgb * uFoliageSunColor
              * vec3(0.67, 0.88, 0.31) * transmitted * 0.25;
          `).replace('#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\nnormal *= faceDirection;\n#endif');
      };
      leafMat.userData.crownNormals = true;
    }
    const canopyDepth = injectWind(new THREE.MeshDepthMaterial({
      map: leafMat.map, alphaTest: leafMat.alphaTest,
      side: THREE.DoubleSide, depthPacking: THREE.RGBADepthPacking,
    }), { freq: 1.0, amp: 1.0 });
    this._canopyDepth = canopyDepth;

    const VARIANTS = 5;
    const lib = [];
    for (let i = 0; i < VARIANTS; i++) {
      const build = i >= 3 ? buildBroadleaf : buildConifer;
      const seed = 8315 + i * 307;
      lib.push({ hi: build(makeRng(seed), 1), lo: build(makeRng(seed), 0) });
    }
    const snagGeos = Array.from({ length: 4 }, (_, i) => buildSnag(makeRng(777 + i * 131)));

    // ── scatter ─────────────────────────────────────────────────────
    const total = settings.treeCount;
    const points = [];
    // Two clusters: the southern forest basin and a thinner belt west of the castle.
    const zones = [
      { c: [40, 620], r: 620, share: 0.62 },
      { c: [-520, 300], r: 380, share: 0.20 },
      { c: [420, 480], r: 320, share: 0.18 },
    ];
    for (const z of zones) {
      const pts = scatterPoints({
        count: Math.round(total * z.share),
        radius: z.r, center: z.c, minDist: 7.5, rng,
        reject: (x, zz) => !canPlant(x, zz)
          || Math.hypot(x - WORLD.castle.x, zz - WORLD.castle.z) < 88
          || Math.hypot(x - WORLD.temple.x, zz - WORLD.temple.z) < 45,
      });
      points.push(...pts);
    }

    // Charred snags live where nothing else can.
    const snagPts = scatterPoints({
      count: Math.round(total * 0.11),
      radius: 520, center: [-90, 40], minDist: 11, rng,
      reject: (x, z) => {
        const lp = lavaProximity(x, z);
        return lp < 0.28 || lp > 0.92 || height(x, z) < 4;
      },
    });

    // ── bucket into tiles ───────────────────────────────────────────
    const buckets = Array.from({ length: TILE_DIV * TILE_DIV }, () => []);
    const snagBuckets = Array.from({ length: TILE_DIV * TILE_DIV }, () => []);
    const tileOf = (x, z) => {
      const ix = clamp(Math.floor(((x + WORLD.half) / WORLD.size) * TILE_DIV), 0, TILE_DIV - 1);
      const iz = clamp(Math.floor(((z + WORLD.half) / WORLD.size) * TILE_DIV), 0, TILE_DIV - 1);
      return iz * TILE_DIV + ix;
    };
    for (const p of points) buckets[tileOf(p[0], p[1])].push(p);
    for (const p of snagPts) snagBuckets[tileOf(p[0], p[1])].push(p);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const nrm = new THREE.Vector3();
    const leafTint = new THREE.Color();

    for (let ti = 0; ti < buckets.length; ti++) {
      const list = buckets[ti];
      const snagList = snagBuckets[ti];
      if (!list.length && !snagList.length) continue;

      const tile = new THREE.Group();
      tile.name = `ForestTile${ti}`;
      const hiGroup = new THREE.Group();
      const loGroup = new THREE.Group();
      tile.add(hiGroup, loGroup);

      // Split this tile's trees across the variant library.
      const perVariant = Array.from({ length: VARIANTS }, () => []);
      for (const p of list) perVariant[Math.floor(rng() * VARIANTS)].push(p);

      const center = new THREE.Vector3();
      let n = 0;

      for (let v = 0; v < VARIANTS; v++) {
        const pts = perVariant[v];
        if (!pts.length) continue;
        const { hi, lo } = lib[v];

        const hiTrunk = new THREE.InstancedMesh(hi.trunkGeo, trunkMat, pts.length);
        const hiLeaf  = new THREE.InstancedMesh(hi.leafGeo, leafMat, pts.length);
        const loTrunk = new THREE.InstancedMesh(lo.trunkGeo, trunkMat, pts.length);
        const loLeaf  = new THREE.InstancedMesh(lo.leafGeo, leafMat, pts.length);
        hiTrunk.castShadow = hiLeaf.castShadow = true;
        loTrunk.castShadow = loLeaf.castShadow = true;
        hiLeaf.receiveShadow = loLeaf.receiveShadow = true;
        hiLeaf.customDepthMaterial = loLeaf.customDepthMaterial = canopyDepth;

        for (let i = 0; i < pts.length; i++) {
          const [x, z] = pts[i];
          const y = height(x, z);
          const s = 0.55 + Math.pow(rng(), 0.65) * 1.05;
          // Slight tilt away from the slope normal keeps hillside trees natural.
          const [nx, ny, nz] = normalAt(x, z, 8);
          nrm.set(nx, ny, nz);
          q.setFromUnitVectors(up, nrm.lerp(up, 0.72).normalize());
          const spin = new THREE.Quaternion().setFromAxisAngle(up, rng() * TAU);
          q.multiply(spin);
          pos.set(x, y - 1.25, z);
          scl.set(s, s * (0.86 + rng() * 0.3), s);
          m.compose(pos, q, scl);
          hiTrunk.setMatrixAt(i, m); hiLeaf.setMatrixAt(i, m);
          loTrunk.setMatrixAt(i, m); loLeaf.setMatrixAt(i, m);
          const shade = 0.82 + rng() * 0.28;
          leafTint.setRGB(shade * (0.91 + rng() * 0.13), shade, shade * (0.84 + rng() * 0.16));
          hiLeaf.setColorAt(i, leafTint);
          loLeaf.setColorAt(i, leafTint);
          center.add(pos); n++;
        }
        hiGroup.add(hiTrunk, hiLeaf);
        loGroup.add(loTrunk, loLeaf);
      }

      if (snagList.length) {
        const lean = new THREE.Quaternion();
        const axis = new THREE.Vector3();
        for (let v = 0; v < snagGeos.length; v++) {
          const mine = snagList.filter((_, i) => i % snagGeos.length === v);
          if (!mine.length) continue;
          const snags = new THREE.InstancedMesh(snagGeos[v], barkMat, mine.length);
          snags.castShadow = true;
          for (let i = 0; i < mine.length; i++) {
            const [x, z] = mine[i];
            const s = 0.7 + rng() * 0.75;
            pos.set(x, height(x, z) - 0.6, z);
            q.setFromAxisAngle(up, rng() * TAU);
            // Dead trees lean: roots burn out and the ground creeps.
            axis.set(rng() - 0.5, 0, rng() - 0.5).normalize();
            lean.setFromAxisAngle(axis, rng() * rng() * 0.32);
            q.premultiply(lean);
            scl.set(s, s * (0.75 + rng() * 0.5), s);
            m.compose(pos, q, scl);
            snags.setMatrixAt(i, m);
            center.add(pos); n++;
          }
          hiGroup.add(snags);
          loGroup.add(snags.clone());
        }
      }

      if (n) center.divideScalar(n);
      loGroup.visible = false;
      this.tiles.push({ node: tile, hi: hiGroup, lo: loGroup, center, radius: WORLD.size / TILE_DIV });
      this.group.add(tile);
    }

    this._treeCount = points.length + snagPts.length;
    this.grass = new Grass(materials, settings, plots);
    this.group.add(this.grass.group);
  }

  get treeCount() { return this._treeCount; }

  /** Distance-based LOD swap + far cull. */
  update(dt, camera) {
    this.grass.update(camera);
    const cp = camera.position;
    for (const t of this.tiles) {
      const d = Math.hypot(cp.x - t.center.x, cp.z - t.center.z) - t.radius * 0.5;
      const near = d < (t.hi.visible ? 455 : 395);
      const visible = d < 1750;
      t.node.visible = visible;
      if (!visible) continue;
      if (t.hi.visible !== near) { t.hi.visible = near; t.lo.visible = !near; }
    }
  }

  dispose() {
    this.grass.dispose();
    this.group.remove(this.grass.group);
    const geos = new Set();
    this.group.traverse(o => { if (o.isInstancedMesh) { geos.add(o.geometry); o.dispose(); } });
    for (const geo of geos) geo.dispose();
    this._canopyDepth.dispose();
  }
}

/* ── grass ────────────────────────────────────────────────────────────── */

/** Five bent blades share a root patch. Each blade has a shaped tip and a
 * darker base, and stays broad enough to read at walking distance. */
function grassTuft() {
  const rng = makeRng(3341);
  const pos = [], colors = [], flex = [], idx = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 2.39996;
    const h = 0.52 + rng() * 0.48, spread = 0.08 + rng() * 0.24;
    const dx = Math.cos(a), dz = Math.sin(a);
    const b = pos.length / 3, w = 0.055 + rng() * 0.025;
    for (const [y, bend, width, tint] of [
      [0, spread, w, 0.48], [h * 0.56, spread + 0.10, w * 0.76, 0.85],
    ]) {
      for (const side of [-1, 1]) {
        pos.push(dx * bend - dz * width * side, y, dz * bend + dx * width * side);
        flex.push(y / h);
        colors.push(tint, tint, tint * 0.86);
      }
    }
    pos.push(dx * (spread + 0.32), h, dz * (spread + 0.32));
    colors.push(1.14, 1.06, 0.86); flex.push(1);
    idx.push(b, b+2, b+1, b+1, b+2, b+3, b+2, b+4, b+3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aFlex', new THREE.Float32BufferAttribute(flex, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export class Grass {
  constructor(materials, settings, plots = []) {
    this.group = new THREE.Group();
    this.group.name = 'Grass';
    this.tiles = [];
    if (!settings.grassCount) return;

    this.geo = grassTuft();
    this.mat = injectWind(new THREE.MeshLambertMaterial({
      color: 0xffffff, side: THREE.DoubleSide, vertexColors: true,
    }), { freq: 1.3, amp: 0.075 });
    const withWind = this.mat.onBeforeCompile;
    this.mat.onBeforeCompile = (shader, renderer) => {
      withWind(shader, renderer);
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
        float fade = 1.0 - smoothstep(46.0, 87.0, length(cameraPosition - instanceMatrix[3].xyz));
        transformed *= fade;
        #include <project_vertex>
      `);
    };
    this.mat.customProgramCacheKey = () => 'grass_tuft';
    const zones = [WORLD.village, WORLD.temple, WORLD.pool];
    const rng = makeRng(31337);
    const maxTufts = Math.min(1800, Math.floor(settings.grassCount / 8));
    const cells = new Map(), cellSize = 52;
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
    const scale = new THREE.Vector3(), pos = new THREE.Vector3();
    const col = new THREE.Color(), matrix = new THREE.Matrix4();
    const lanes = VILLAGE_LANES;
    let count = 0;
    for (let i = 0; i < 550 && count < maxTufts; i++) {
      const zone = zones[i % zones.length];
      const a = rng() * TAU, r = zone.radius * (0.12 + 0.91 * rng());
      const cx = zone.x + Math.cos(a) * r, cz = zone.z + Math.sin(a) * r;
      const dp = Math.hypot(cx - WORLD.village.x, cz - WORLD.village.z);
      if (zone === WORLD.village && (dp < 10 || lanes.some(lane =>
        Math.cos(a - lane) > 0 && Math.abs(Math.sin(a - lane) * dp) < 7.5))) continue;
      for (let k = 0; k < 18 && count < maxTufts; k++) {
        const angle = rng() * TAU, dist = Math.sqrt(rng()) * 6;
        const x = cx + Math.cos(angle) * dist, z = cz + Math.sin(angle) * dist;
        if (isOnWater(x, z) || lavaProximity(x, z) > 0.28) continue;
        if (zone === WORLD.village && plots.some(plot =>
          (x - plot.x) ** 2 + (z - plot.z) ** 2 < 7.5 ** 2)) continue;
        const h = height(x, z);
        if (h < 8 || h > 110 || Math.abs(h - height(x + 1.0, z + 0.65)) > 0.45) continue;
        const ix = Math.floor(x / cellSize), iz = Math.floor(z / cellSize);
        const key = ix + ',' + iz;
        if (!cells.has(key)) cells.set(key, []);
        const lush = clamp(0.5 + noise.fbm2(x * 0.022, z * 0.022, 2) * 0.65, 0, 1);
        const size = (dp < 55 && zone === WORLD.village ? 0.61 : 1.0)
          * (0.37 + rng() * 0.56 + lush * 0.24);
        pos.set(x, h - 0.085, z);
        q.setFromAxisAngle(up, rng() * TAU);
        scale.set(size, size * (0.7 + rng() * 0.4), size);
        matrix.compose(pos, q, scale);
        col.setRGB(0.19 - lush * 0.10, 0.145 + lush * 0.04, 0.045 + lush * 0.006);
        cells.get(key).push([matrix.clone(), col.clone()]);
        count++;
      }
    }
    for (const tufts of cells.values()) {
      const mesh = new THREE.InstancedMesh(this.geo, this.mat, tufts.length);
      for (let i = 0; i < tufts.length; i++) {
        mesh.setMatrixAt(i, tufts[i][0]);
        mesh.setColorAt(i, tufts[i][1]);
      }
      mesh.computeBoundingSphere();
      mesh.visible = false;
      this.tiles.push({ mesh });
      this.group.add(mesh);
    }
  }

  update(camera) {
    for (const t of this.tiles) {
      const sphere = t.mesh.boundingSphere;
      t.mesh.visible = sphere.center.distanceToSquared(camera.position) < (90 + sphere.radius) ** 2;
    }
  }

  dispose() {
    for (const t of this.tiles) t.mesh.dispose();
    this.geo?.dispose();
    this.mat?.dispose();
  }
}
