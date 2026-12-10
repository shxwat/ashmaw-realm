/**
 * Emberhold — the village on the plateau between the lake and the river.
 *
 * Layout is grown, not gridded: a plaza with a well, three lanes radiating out,
 * cottages set back from the lanes with their gables turned to the wind. Houses
 * are drawn from four merged variants and instanced.
 *
 * The village is where the lighting story pays off: every window is an emissive
 * quad with its own flicker phase, so at night the settlement reads as *lived
 * in*, and when the dragon breathes fire the whole cluster gets rim-lit by the
 * shared fire light in injectAmbient().
 */
import * as THREE from 'three';
import { makeRng, noise } from '../utils/Noise.js';
import { TAU, clamp, hash11 } from '../utils/MathX.js';
import { WORLD, VILLAGE_LANES, height, canBuild, isOnLava, isOnWater } from '../world/Heightfield.js';
import { box, roofPrism, meshFrom, mergeSafe } from './Blocks.js';
import { G } from '../materials/GlobalUniforms.js';
import { cloudNoise } from '../materials/CloudNoise.js';

/* ── one cottage ──────────────────────────────────────────────────────── */

function buildCottage(rng, detail, profile) {
  const w = profile.width * (0.9 + rng() * 0.2);
  const d = profile.depth * (0.9 + rng() * 0.2);
  const h = profile.height * (0.94 + rng() * 0.12);
  const storeys = profile.storeys;
  const H = h * storeys;
  const roofW = storeys === 2 ? w + 1.1 : w;
  const roofD = storeys === 2 ? d + 1.1 : d;

  const plaster = [];
  const timber = [];
  const foundation = [];
  const doors = [];
  const roofParts = [];
  const windows = [];

  // Give each storey its own shell. Timber sits proud of the plaster and
  // meets at the joints, so distant views do not resolve competing faces.
  const shell = box(w, h - 0.88, d, 0, (h + 0.88) / 2, 0);
  if (profile.wall === 'sandstone') {
    const uv = shell.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const face = Math.floor(i / 4);
      uv.setXY(i, uv.getX(i) * (face < 2 ? d : w) / 2.65 + 0.31 * face,
        uv.getY(i) * (h - 0.88) / 2.65);
    }
  }
  plaster.push(shell);
  if (storeys === 2) plaster.push(box(roofW, h, roofD, 0, h * 1.5, 0));
  foundation.push(box(w + 0.40, 2.64, d + 0.40, 0, -0.44, 0));
  foundation.push(box(w + 0.54, 0.18, d + 0.54, 0, 0.95, 0));

  const t = 0.30;
  for (let floor = 0; floor < storeys; floor++) {
    const W = floor === 0 ? w : roofW;
    const D = floor === 0 ? d : roofD;
    const bottom = floor === 0 ? 1.04 : h;
    const top = (floor + 1) * h;
    const span = top - bottom - 2 * t;
    const middle = (bottom + top) / 2;
    for (const y of [bottom + t / 2, top - t / 2]) {
      for (const sign of [-1, 1]) {
        timber.push(box(W + 0.48, t, 0.24, 0, y, sign * (D / 2 + 0.11)));
        timber.push(box(0.24, t, D - 0.04, sign * (W / 2 + 0.11), y, 0));
      }
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        timber.push(box(0.43, span, 0.43, sx * (W / 2 - 0.02), middle, sz * (D / 2 - 0.02)));
      }
      timber.push(box(t, span, t, 0, middle, sx * D / 2));
      timber.push(box(t, span, t, sx * W / 2, middle, 0));
      if (detail) {
        const fromX = sx * W * 0.27, toX = sx * (W / 2 - 0.12);
        const fromY = bottom + t * 0.58, toY = bottom + t + span * 0.68;
        const brace = box(0.19, Math.hypot(toX - fromX, toY - fromY), 0.17);
        brace.rotateZ(-Math.atan2(toX - fromX, toY - fromY));
        brace.translate((fromX + toX) / 2, (fromY + toY) / 2, -D / 2 - 0.10);
        timber.push(brace);
      }
    }
  }

  const roofH = profile.roof * (0.86 + rng() * 0.28);
  const top = H;
  const roof = roofPrism(roofW, roofD, roofH, { overhang: 0.75, openEnds: true });
  // Bury the soffit a little below the plaster cap to separate the surfaces.
  roof.translate(0, top - 0.06, 0);
  roofParts.push(roof);
  // The verges project beyond two plaster gables. Each end fills the actual
  // roof profile above its wall, including the short rise beneath the eave.
  const eaveRise = roofH * 0.75 / (roofD / 2 + 0.75);
  for (const sign of [-1, 1]) {
    const end = new THREE.Shape();
    end.moveTo(-roofD / 2, 0);
    end.lineTo(roofD / 2, 0);
    end.lineTo(roofD / 2, eaveRise);
    end.lineTo(0, roofH);
    end.lineTo(-roofD / 2, eaveRise);
    end.closePath();
    const infill = new THREE.ShapeGeometry(end);
    infill.rotateY(sign * Math.PI / 2);
    infill.translate(sign * roofW / 2, top - 0.06, 0);
    plaster.push(infill);
    timber.push(box(0.23, roofH - 0.18, 0.24, sign * (roofW / 2 + 0.06), top + roofH / 2 - 0.04, 0));
  }
  // Ridge cap and eave boards give the roof thickness and a proper shadow line.
  timber.push(box(roofW + 1.55, 0.24, 0.36, 0, top + roofH + 0.03, 0));
  for (const s of [-1, 1]) {
    timber.push(box(roofW + 1.5, 0.22, 0.28, 0, top + 0.16, s * (roofD / 2 + 0.72)));
  }

  // Chimney.
  const cx = (rng() - 0.5) * w * 0.5;
  const cz = (rng() - 0.5) * d * 0.4;
  // A real stack clears the ridge by under a metre; a tall square tower on
  // every cottage is what made the village read as a toy set.
  const chimH = roofH + 1.15;
  const chim = box(1.05, chimH, 1.05, cx, top + chimH / 2 - 0.6, cz);
  const chimCap = box(1.3, 0.2, 1.3, cx, top + chimH - 0.5, cz);
  const chimTop = { x: cx, y: top + chimH - 0.34, z: cz };

  // Casements sit inside individual timber bays. Rotate through the faces
  // to keep neighbouring windows and shutters from occupying the same plane.
  const firstFace = Math.floor(rng() * 4);
  const winCount = 2 + storeys;
  for (let i = 0; i < winCount; i++) {
    const face = (firstFace + i) % 4;
    const upper = storeys === 2 && i % 2 === 1;
    const W = upper ? roofW : w;
    const D = upper ? roofD : d;
    const wy = (upper ? h : 0) + h * 0.56;
    const ww = 0.9 + rng() * 0.36, wh = 1.12 + rng() * 0.36;
    const along = (face === 0 || rng() > 0.5 ? 1 : -1) * (face < 2 ? W : D) * 0.25;
    const rot = [0, Math.PI, Math.PI / 2, -Math.PI / 2][face];
    const bx = face < 2 ? 0 : (face === 2 ? W / 2 : -W / 2);
    const bz = face < 2 ? (face === 0 ? D / 2 : -D / 2) : 0;
    const place = (part) => {
      part.rotateY(rot);
      part.translate(bx, wy, bz);
      return part;
    };
    const g = new THREE.PlaneGeometry(ww, wh);
    g.translate(along, 0, 0.13);
    windows.push(place(g));

    // Recessed casement frames and shutters turn the emissive plane into a
    // genuine opening while preserving the instanced-village performance.
    for (const sx of [-1, 1]) timber.push(place(box(0.14, wh + 0.30, 0.18, along + sx * (ww / 2 + 0.05), 0, 0.18)));
    for (const sy of [-1, 1]) timber.push(place(box(ww - 0.04, 0.14, 0.18, along, sy * (wh / 2 + 0.05), 0.18)));
    timber.push(place(box(0.10, wh, 0.16, along, 0, 0.21)));
    if (rng() > 0.42) {
      for (const sx of [-1, 1]) doors.push(place(box(ww * 0.42, wh * 0.84, 0.10, along + sx * ww * 0.48, 0, 0.27)));
    }
  }

  // Board joints, a forged latch and a pair of straps remain legible on foot.
  const doorX = -w * 0.25;
  doors.push(box(1.55, 2.45, 0.18, doorX, 1.225, d / 2 + 0.31));
  timber.push(box(1.85, 0.18, 0.24, doorX, 2.54, d / 2 + 0.31));
  foundation.push(box(2.45, 0.32, 1.25, doorX, 0.16, d / 2 + 0.62));
  const iron = [];
  for (const y of [0.64, 1.9]) {
    iron.push(box(0.98, 0.085, 0.065, doorX - 0.21, y, d / 2 + 0.43));
  }
  iron.push(box(0.24, 0.11, 0.11, doorX + 0.5, 1.19, d / 2 + 0.46));
  for (let i = -2; i <= 2; i++) {
    doors.push(box(0.012, 2.32, 0.025, doorX + i * 0.27 + 0.1, 1.22, d / 2 + 0.402));
  }

  // three drives per-instance tint through vColor, which needs BOTH
  // vertexColors on the material and a base colour attribute on the geometry —
  // instanceColor alone multiplies against nothing.
  const winGeo = mergeSafe(windows);
  if (winGeo) {
    const n = winGeo.attributes.position.count;
    winGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  }

  return {
    plaster: mergeSafe(plaster),
    foundation: mergeSafe(foundation),
    timber: mergeSafe(timber),
    roof: mergeSafe(roofParts),
    chimney: mergeSafe([chim, chimCap]),
    doors: mergeSafe(doors),
    iron: mergeSafe(iron),
    windows: winGeo,
    chimTop, w, d, H: H + roofH,
  };
}

/* ── the village ──────────────────────────────────────────────────────── */

export class Village {
  constructor(materials, settings) {
    this.group = new THREE.Group();
    this.group.name = 'Village';
    const rng = makeRng(90210);
    const V = WORLD.village;

    this.walkObstacles = [];
    this.plaza = new THREE.Vector3(V.x, height(V.x, V.z), V.z);

    // ── plots: three lanes fanning off the plaza ────────────────────
    const plots = [];
    const lanes = VILLAGE_LANES;
    for (const laneA of lanes) {
      const len = 105 + rng() * 45;
      for (let s = 12; s < len; s += 13 + rng() * 9) {
        for (const side of [-1, 1]) {
          if (rng() < 0.22) continue;
          const off = (7.5 + rng() * 5) * side;
          const x = V.x + Math.cos(laneA) * s + Math.cos(laneA + Math.PI / 2) * off;
          const z = V.z + Math.sin(laneA) * s + Math.sin(laneA + Math.PI / 2) * off;
          if (!canBuild(x, z) || plots.some(p => Math.hypot(p.x - x, p.z - z) < 15)) continue;
          plots.push({ x, z, ry: laneA + Math.PI / 2 + (rng() - 0.5) * 0.35 });
        }
      }
    }
    // A few outliers on the fringe.
    for (let i = 0; i < 5; i++) {
      const a = rng() * TAU, r = 120 + rng() * 60;
      const x = V.x + Math.cos(a) * r, z = V.z + Math.sin(a) * r;
      if (canBuild(x, z) && plots.every(p => Math.hypot(p.x - x, p.z - z) >= 15)) plots.push({ x, z, ry: rng() * TAU });
    }

    // ── instance the variants ───────────────────────────────────────
    const profiles = [
      { width: 10.6, depth: 6.6, height: 4.2, storeys: 1, roof: 2.6, wall: 'sandstone' },
      { width: 9.8, depth: 7.1, height: 3.5, storeys: 1, roof: 4.1, wall: 'plaster' },
      { width: 7.1, depth: 6.0, height: 4.6, storeys: 2, roof: 3.3, wall: 'plaster' },
      { width: 6.3, depth: 5.5, height: 3.9, storeys: 1, roof: 3.2, wall: 'plaster' },
    ];
    const lib = profiles.map(profile => buildCottage(rng, settings.houseDetail, profile));

    const buckets = lib.map(() => []);
    for (const p of plots) buckets[Math.floor(rng() * lib.length)].push(p);

    this.chimneys = [];
    this.windowMeshes = [];

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    const winMat = new THREE.MeshBasicMaterial({
      color: 0xffcb8e, side: THREE.FrontSide, vertexColors: true,
    });
    this.windowMaterial = winMat;

    const wallColor = new THREE.Color();
    const roofColor = new THREE.Color();
    lib.forEach((variant, vi) => {
      const list = buckets[vi];
      if (!list.length) return;
      const mk = (geo, mat, cast = true) => {
        if (!geo) return null;
        const inst = new THREE.InstancedMesh(geo, mat, list.length);
        inst.castShadow = cast;
        inst.receiveShadow = true;
        return inst;
      };
      const iPlaster = mk(variant.plaster, materials.get(profiles[vi].wall));
      const iFoundation = mk(variant.foundation, materials.get('stoneDark'));
      const iTimber = mk(variant.timber, materials.get('wood'));
      const iRoof = mk(variant.roof, vi % 2 ? materials.get('thatch') : materials.get('tile'));
      const iChim = mk(variant.chimney, materials.get('stoneDark'));
      const iDoor = mk(variant.doors, materials.get('woodDark'));
      const iIron = mk(variant.iron, materials.get('iron'), false);
      const iWin = mk(variant.windows, winMat, false);
      if (iWin) {
        iWin.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
        this.windowMeshes.push({ mesh: iWin, count: list.length, seed: vi * 13 });
      }

      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const y = height(p.x, p.z) - 0.35;
        const s = 0.9 + rng() * 0.35;
        pos.set(p.x, y, p.z);
        q.setFromAxisAngle(up, p.ry);
        scl.set(s, s * (0.94 + rng() * 0.2), s);
        m.compose(pos, q, scl);
        this.addWalkObstacle(p.x, p.z, variant.w * s + 0.54, variant.d * s + 0.54, p.ry);
        // Props use the measured wall position and the same house transform.
        p.signMount = new THREE.Vector3(variant.w * 0.40, 0, variant.d / 2 + 0.04).applyMatrix4(m);
        for (const inst of [iPlaster, iFoundation, iTimber, iRoof, iChim, iDoor, iIron, iWin]) inst?.setMatrixAt(i, m);

        const age = 0.78 + noise.simplex2(p.x * 0.061, p.z * 0.057) * 0.18;
        // Lime-washed walls: off-white to oatmeal, never peach.
        wallColor.setRGB(age * 1.00, age * (0.95 + vi * 0.02), age * (0.86 + vi * 0.03));
        // Weathered clay: fired tiles darken, lichen and soot grey them out.
        const weather = 0.5 + noise.simplex2(p.x * 0.11 + 7.0, p.z * 0.13) * 0.5;
        roofColor.setRGB(age * (0.86 - weather * 0.14), age * (0.84 - weather * 0.06), age * (0.82 - weather * 0.04));
        iPlaster?.setColorAt(i, wallColor);
        iRoof?.setColorAt(i, roofColor);

        // Register the chimney mouth for smoke.
        const c = new THREE.Vector3(variant.chimTop.x, variant.chimTop.y, variant.chimTop.z).applyMatrix4(m);
        this.chimneys.push(c);
      }
      for (const inst of [iPlaster, iFoundation, iTimber, iRoof, iChim, iDoor, iIron, iWin]) if (inst) this.group.add(inst);
    });

    this.houseCount = plots.length;
    this.plots = plots;

    // ── plaza furniture ─────────────────────────────────────────────
    this.group.add(this._buildWell(materials, rng));
    this.group.add(this._buildStalls(materials, rng));
    this.group.add(this._buildFences(materials, rng));
    this._buildHearthSmoke(materials, settings);
  }

  get walkSpawn() {
    const V = WORLD.village;
    const candidates = [[0, 7], [-6, 7], [6, 7], [-8, 0], [8, 0], [0, 12]];
    const [dx, dz] = candidates.find(([x, z]) => !this.blocksWalking(V.x + x, V.z + z)) ?? [0, 6];
    return { x: V.x + dx, z: V.z + dz };
  }

  addWalkObstacle(x, z, width, depth, rotation = 0) {
    this.walkObstacles.push({
      x, z, halfX: width / 2 + 0.34, halfZ: depth / 2 + 0.34,
      cos: Math.cos(rotation), sin: Math.sin(rotation),
    });
  }

  blocksWalking(x, z) {
    return this.walkObstacles.some(o => {
      const dx = x - o.x, dz = z - o.z;
      return Math.abs(dx * o.cos - dz * o.sin) < o.halfX &&
             Math.abs(dx * o.sin + dz * o.cos) < o.halfZ;
    });
  }

  _buildWell(materials, rng) {
    const g = new THREE.Group();
    g.name = 'Well';
    const V = WORLD.village;
    const y = height(V.x, V.z);
    const parts = [];
    this.addWalkObstacle(V.x, V.z, 4.25, 4.25);
    for (let course = 0; course < 4; course++) {
      for (let i = 0; i < 20; i++) {
        const angle = (i + (course % 2) * 0.5) / 20 * TAU;
        const radius = 2.10 + (3 - course) * 0.055;
        const block = box(0.675, 0.375, 0.47,
          radius * Math.cos(angle), 0.21 + course * 0.39, radius * Math.sin(angle), Math.PI / 2 - angle);
        parts.push(block);
      }
    }
    const inner = new THREE.CylinderGeometry(1.86, 1.96, 1.6, 24, 1, true);
    inner.scale(-1, 1, 1);
    inner.translate(0, 0.8, 0);
    const coping = new THREE.RingGeometry(1.82, 2.35, 24);
    coping.rotateX(-Math.PI / 2);
    coping.translate(0, 1.6, 0);
    parts.push(inner, coping);
    parts.push(box(6.4, 0.5, 6.4, 0, 0.15, 0));
    const stone = meshFrom(parts, materials.get('stone'), { name: 'WellStone' });
    const posts = [];
    for (const s of [-1, 1]) posts.push(box(0.3, 4.4, 0.3, s * 1.9, 2.2, 0));
    posts.push(box(0.3, 0.3, 5, 0, 4.3, 0, Math.PI / 2));
    const roof = roofPrism(5.4, 3.4, 1.5, { overhang: 0.4 });
    roof.translate(0, 4.4, 0);
    const wood = meshFrom([...posts, roof], materials.get('woodDark'), { name: 'WellTimber' });
    if (stone) g.add(stone);
    if (wood) g.add(wood);
    g.position.set(V.x, y, V.z);
    return g;
  }

  _buildStalls(materials, rng) {
    const g = new THREE.Group();
    g.name = 'MarketStalls';
    const V = WORLD.village;
    const cloth = materials.get('cloth');
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.6;
      const r = 16 + rng() * 12;
      const x = V.x + Math.cos(a) * r, z = V.z + Math.sin(a) * r;
      const y = height(x, z);
      const posts = [];
      const w = 4 + rng() * 2, d = 2.6 + rng();
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        posts.push(box(0.2, 3.2, 0.2, sx * w / 2, 1.6, sz * d / 2));
      }
      posts.push(box(w, 0.28, d, 0, 1.1, 0));
      this.addWalkObstacle(x, z, w, d, a);
      const wood = meshFrom(posts, materials.get('woodDark'), { name: `Stall${i}` });
      // Awning gets the wind shader for free (cloth material).
      const awn = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.8, d + 1.4, 6, 4), cloth);
      awn.rotation.x = -Math.PI / 2 + 0.18;
      awn.position.y = 3.3;
      awn.castShadow = true;
      const s = new THREE.Group();
      if (wood) s.add(wood);
      s.add(awn);
      s.position.set(x, y, z);
      s.rotation.y = a;
      g.add(s);
    }
    return g;
  }

  _buildFences(materials, rng) {
    const parts = [];
    const V = WORLD.village;
    for (let f = 0; f < 9; f++) {
      const a = rng() * TAU;
      const r = 40 + rng() * 90;
      let x = V.x + Math.cos(a) * r, z = V.z + Math.sin(a) * r;
      const dir = rng() * TAU;
      const n = 6 + Math.floor(rng() * 10);
      for (let i = 0; i < n; i++) {
        x += Math.cos(dir) * 2.4;
        z += Math.sin(dir) * 2.4;
        if (isOnLava(x, z) || isOnWater(x, z)) break;
        const y = height(x, z);
        const post = box(0.18, 1.5, 0.18, x, y + 0.75, z);
        parts.push(post);
        if (i > 0) {
          this.addWalkObstacle(x - Math.cos(dir) * 1.2, z - Math.sin(dir) * 1.2, 2.5, 0.15, -dir);
          for (const hy of [0.55, 1.15]) {
            const rail = box(2.5, 0.12, 0.1, x - Math.cos(dir) * 1.2, y + hy, z - Math.sin(dir) * 1.2, -dir);
            parts.push(rail);
          }
        }
      }
    }
    return meshFrom(parts, materials.get('woodDark'), { name: 'Fences' }) ?? new THREE.Group();
  }

  /**
   * Wood smoke from the active hearths, in one draw.
   *
   * Real chimney smoke is a continuous plume, not a string of puffs: it
   * climbs a few metres on its own heat, is bent over by the wind into a long
   * drifting trail that widens and thins, and its colour depends on where the
   * sun is — blue-grey lit from the front, a bright warm fringe when backlit.
   */
  _buildHearthSmoke(materials, settings) {
    const per = settings.tier === 'low' ? 18 : 30;
    const lit = this.chimneys.filter((_, i) => hash11(i + 59) < 0.56).slice(0, 40);
    const count = lit.length * per;
    const geo = new THREE.BufferGeometry();
    const base = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const slice = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const hearth = Math.floor(i / per);
      lit[hearth].toArray(base, i * 3);
      seed[i] = hash11(hearth + 83);
      slice[i] = (i % per) / per;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(base, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.setAttribute('aSlice', new THREE.BufferAttribute(slice, 1));

    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uTime: G.uTime, uWindDir: G.uWindDir, uWindStrength: G.uWindStrength,
        uLightDir: G.uSunDir, uLightColor: G.uSunColor, uAir: G.uFogColor,
        uNight: { value: 0 }, uSprite: { value: materials.T.smoke },
        uNoise: { value: cloudNoise() }, uPixelHeight: { value: 720 },
      },
      vertexShader: /* glsl */`
        attribute float aSeed, aSlice;
        varying float vFade, vAngle, vAge, vSeed, vBack;
        uniform float uTime, uWindStrength, uPixelHeight;
        uniform vec2 uWindDir;
        uniform vec3 uLightDir;
        void main() {
          float age = fract(uTime / (16.0 + 7.0 * aSeed) + aSeed + aSlice);
          float gust = sin(uTime * 0.31 + aSeed * 20.0 - age * 4.0) + 0.5 * sin(uTime * 0.83 + aSeed * 7.0);
          vec3 p = position;
          // Buoyant rise that slows as the smoke cools and mixes.
          p.y += (1.0 - exp(-age * 3.2)) * (9.0 + 4.0 * aSeed) + age * (7.0 + 5.0 * aSeed);
          // Bent over and carried downwind, further the older it is.
          float carry = age * (10.0 + 8.0 * aSeed + 2.5 * gust) + age * age * 22.0;
          p.xz += uWindDir * carry * uWindStrength;
          // Meander across the wind: eddies shed by the roof.
          p.xz += vec2(-uWindDir.y, uWindDir.x) * (sin(age * 6.0 + aSeed * 47.0 + uTime * 0.2) * (0.6 + age * 3.5) + gust * age * 1.6);
          vFade = smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.45, 1.0, age));
          vAngle = aSlice * 31.0 + age * (0.8 + aSeed);
          vAge = age;
          vSeed = aSeed + aSlice * 2.3;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vec3 toCam = normalize(-mv.xyz);
          vBack = max(0.0, dot(-toCam, normalize(mat3(viewMatrix) * uLightDir)));
          gl_Position = projectionMatrix * mv;
          float diameter = 1.2 + 13.0 * pow(age, 0.8);
          gl_PointSize = clamp(diameter * uPixelHeight * 0.5 * projectionMatrix[1][1] / max(-mv.z, 1.0), 1.0, 380.0);
        }`,
      fragmentShader: /* glsl */`
        varying float vFade, vAngle, vAge, vSeed, vBack;
        uniform vec3 uLightDir, uLightColor, uAir;
        uniform float uNight;
        uniform sampler2D uSprite;
        uniform sampler2D uNoise;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float c = cos(vAngle), s = sin(vAngle);
          vec2 uv = mat2(c, -s, s, c) * p + 0.5;
          float shear = texture2D(uNoise, uv * 0.79 + vSeed).r - 0.5;
          vec2 torn = uv + vec2(shear * 0.32, -shear * 0.22) * (0.35 + vAge);
          float density = texture2D(uSprite, torn).a;
          float grain = texture2D(uNoise, torn * 1.65 + vSeed * 0.76).r;
          float silhouette = 1.0 - smoothstep(0.24, 0.50, length(p));
          // Dense at the chimney, thinning as it spreads.
          float thickness = mix(0.36, 0.08, smoothstep(0.0, 0.8, vAge));
          float alpha = density * silhouette * smoothstep(0.16, 0.66, grain) * vFade * thickness;
          if (alpha < 0.002) discard;
          vec3 light = normalize(mat3(viewMatrix) * uLightDir);
          vec3 normal = normalize(vec3(p.x * 2.4, -p.y * 2.4, 0.48 + grain * 0.55));
          float wrap = clamp((dot(normal, light) + 0.5) / 1.5, 0.0, 1.0);
          vec3 sun = min(uLightColor, vec3(2.4));
          // Fine smoke scatters blue to the side; thin edges glow toward the sun.
          vec3 ambient = uAir * vec3(1.35, 1.42, 1.55);
          // Wood smoke: grey, a touch warm and dense at the flue, bluer as it thins.
          vec3 smoke = mix(vec3(0.36, 0.37, 0.40), vec3(0.27, 0.25, 0.23), smoothstep(0.0, 0.25, 0.25 - vAge));
          vec3 col = smoke * (ambient + sun * wrap * 0.22);
          col += sun * pow(vBack, 6.0) * (1.0 - density * 0.7) * 0.55;
          col = mix(col, col * vec3(0.30, 0.34, 0.42), uNight * 0.6);
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    const viewport = new THREE.Vector4();
    pts.onBeforeRender = renderer => {
      mat.uniforms.uPixelHeight.value = renderer.getCurrentViewport(viewport).w;
    };
    pts.frustumCulled = false;
    pts.name = 'HearthSmoke';
    this.hearthSmoke = pts;
    this.group.add(pts);
  }

  /**
   * Candlelight varies gently by household and dims during a blast.
   * @param nightness 0 = daylight (windows dark), 1 = full night
   */
  update(dt, elapsed, nightness = 1, disturbance = 0) {
    const base = clamp(nightness, 0, 1);
    this.hearthSmoke.material.uniforms.uNight.value = base;
    for (const w of this.windowMeshes) {
      const arr = w.mesh.instanceColor.array;
      for (let i = 0; i < w.count; i++) {
        const s = hash11(i * 7.13 + w.seed);
        const flame = 0.86 + 0.08 * Math.sin(elapsed * (1.2 + s) + s * 40)
          + 0.04 * Math.sin(elapsed * 3.1 + s * 12);
        const shelter = 1 - disturbance * (0.18 + 0.12 * Math.sin(elapsed * 1.2 + s * 30));
        const lit = base * flame * shelter;
        arr[i * 3] = 0.045 + lit;
        arr[i * 3 + 1] = 0.075 + 0.66 * lit;
        arr[i * 3 + 2] = 0.115 + 0.28 * lit;
      }
      w.mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose() {
    this.hearthSmoke.material.dispose();
    this.group.traverse((o) => o.geometry?.dispose());
  }
}
