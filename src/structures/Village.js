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
import { WORLD, height, canBuild, isOnLava, isOnWater } from '../world/Heightfield.js';
import { buildRibbon } from '../world/Ribbon.js';
import { box, roofPrism, meshFrom, mergeSafe } from './Blocks.js';
import { G } from '../materials/GlobalUniforms.js';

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
  plaster.push(box(w, h - 0.88, d, 0, (h + 0.88) / 2, 0));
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
  const chimH = roofH + 3.4;
  const chim = box(1.5, chimH, 1.5, cx, top + chimH / 2 - 0.6, cz);
  const chimCap = box(1.9, 0.25, 1.9, cx, top + chimH - 0.48, cz);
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

  // One proper entrance, proud of the wall with lintel and stone threshold.
  const doorX = -w * 0.25;
  doors.push(box(1.55, 2.45, 0.18, doorX, 1.225, d / 2 + 0.31));
  timber.push(box(1.85, 0.18, 0.24, doorX, 2.54, d / 2 + 0.31));
  foundation.push(box(2.45, 0.32, 1.25, doorX, 0.16, d / 2 + 0.62));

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

    this.plaza = new THREE.Vector3(V.x, height(V.x, V.z), V.z);

    // ── plots: three lanes fanning off the plaza ────────────────────
    const plots = [];
    const lanes = [0.4, 2.1, 4.0];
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
      { width: 10.6, depth: 6.6, height: 4.2, storeys: 1, roof: 2.6, wall: 'stone' },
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
        // Props use the measured wall position and the same house transform.
        p.signMount = new THREE.Vector3(variant.w * 0.40, 0, variant.d / 2 + 0.04).applyMatrix4(m);
        for (const inst of [iPlaster, iFoundation, iTimber, iRoof, iChim, iDoor, iWin]) inst?.setMatrixAt(i, m);

        const age = 0.78 + noise.simplex2(p.x * 0.061, p.z * 0.057) * 0.18;
        wallColor.setRGB(age * 1.13, age * (0.91 + vi * 0.045), age * (0.76 + vi * 0.071));
        roofColor.setRGB(age * 1.17, age * 1.04, age * 0.93);
        iPlaster?.setColorAt(i, wallColor);
        iRoof?.setColorAt(i, roofColor);

        // Register the chimney mouth for smoke.
        const c = new THREE.Vector3(variant.chimTop.x, variant.chimTop.y, variant.chimTop.z).applyMatrix4(m);
        this.chimneys.push(c);
      }
      for (const inst of [iPlaster, iFoundation, iTimber, iRoof, iChim, iDoor, iWin]) if (inst) this.group.add(inst);
    });

    this.houseCount = plots.length;
    this.plots = plots;

    // ── plaza furniture ─────────────────────────────────────────────
    this.group.add(this._buildWell(materials, rng));
    this.group.add(this._buildStalls(materials, rng));
    this.group.add(this._buildFences(materials, rng));
    this.group.add(this._buildRoads(materials, rng, lanes));
    this._buildHearthSmoke(materials, settings);
  }

  _buildWell(materials, rng) {
    const g = new THREE.Group();
    g.name = 'Well';
    const V = WORLD.village;
    const y = height(V.x, V.z);
    const parts = [];
    const ring = new THREE.CylinderGeometry(2.2, 2.4, 1.6, 16, 1, true);
    ring.translate(0, 0.8, 0);
    parts.push(ring);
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
          for (const hy of [0.55, 1.15]) {
            const rail = box(2.5, 0.12, 0.1, x - Math.cos(dir) * 1.2, y + hy, z - Math.sin(dir) * 1.2, -dir);
            parts.push(rail);
          }
        }
      }
    }
    return meshFrom(parts, materials.get('woodDark'), { name: 'Fences' }) ?? new THREE.Group();
  }

  /** Beaten-earth lanes, draped on the terrain. */
  _buildRoads(materials, rng, lanes) {
    const g = new THREE.Group();
    g.name = 'Lanes';
    const V = WORLD.village;
    const mat = materials.get('dirt').clone();
    mat.onBeforeCompile = materials.get('dirt').onBeforeCompile;
    mat.customProgramCacheKey = materials.get('dirt').customProgramCacheKey;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2;
    mat.polygonOffsetUnits = -2;

    for (const a of lanes) {
      const pts = [];
      for (let s = 0; s < 150; s += 15) {
        const wob = noise.simplex2(s * 0.02, a * 10) * 9;
        pts.push([
          V.x + Math.cos(a) * s + Math.cos(a + Math.PI / 2) * wob,
          V.z + Math.sin(a) * s + Math.sin(a + Math.PI / 2) * wob,
        ]);
      }
      const geo = buildRibbon(pts, {
        width: 4.2, widthJitter: 0.3, yOffset: 0.14,
        segmentsPerUnit: 1 / 4, uvScale: 0.25, taperEnds: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      g.add(mesh);
    }
    // The road out to the castle bridge.
    const toCastle = [];
    for (let t = 0; t <= 1.001; t += 0.1) {
      const x = V.x + (-40 - V.x) * t;
      const z = V.z + (300 - V.z) * t;
      toCastle.push([x + Math.sin(t * 6) * 12, z + Math.cos(t * 5) * 8]);
    }
    const road = new THREE.Mesh(buildRibbon(toCastle, {
      width: 5.5, yOffset: 0.14, segmentsPerUnit: 1 / 5, uvScale: 0.25, taperEnds: false,
    }), mat);
    road.receiveShadow = true;
    g.add(road);
    return g;
  }

  /** Thin hearth smoke from every chimney — one Points cloud for all of them. */
  _buildHearthSmoke(materials, settings) {
    const per = 14;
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
        uSprite: { value: materials.T.smoke }, uPixelHeight: { value: 720 },
      },
      vertexShader: /* glsl */`
        attribute float aSeed, aSlice;
        varying float vFade, vAngle;
        uniform float uTime, uWindStrength, uPixelHeight;
        uniform vec2 uWindDir;
        void main() {
          float age = fract(uTime / (8.5 + 3.0 * aSeed) + aSeed + aSlice);
          vec3 p = position;
          p.y += age * (10.0 + 3.0 * aSeed);
          p.xz += uWindDir * pow(age, 1.5) * (3.2 + 4.5 * aSeed) * uWindStrength;
          p.xz += vec2(sin(age * 7.0 + aSeed * 20.0), cos(age * 5.0 + aSeed * 30.0)) * age * 0.70;
          vFade = smoothstep(0.0, 0.055, age) * (1.0 - smoothstep(0.25, 1.0, age));
          vAngle = aSlice * 41.0 + age * 1.2;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float diameter = 1.3 + 6.8 * age;
          gl_PointSize = clamp(diameter * uPixelHeight * 0.5 * projectionMatrix[1][1] / max(-mv.z, 1.0), 1.0, 140.0);
        }`,
      fragmentShader: /* glsl */`
        varying float vFade, vAngle;
        uniform sampler2D uSprite;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float c = cos(vAngle), s = sin(vAngle);
          vec2 uv = mat2(c, -s, s, c) * p + 0.5;
          float density = texture2D(uSprite, uv).a * (1.0 - smoothstep(0.28, 0.5, length(p)));
          float alpha = density * vFade * 0.22;
          if (alpha < 0.001) discard;
          gl_FragColor = vec4(vec3(0.26, 0.235, 0.215), alpha);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    const viewport = new THREE.Vector4();
    pts.onBeforeRender = renderer => {
      mat.uniforms.uPixelHeight.value = renderer.getCurrentViewport(viewport).w;
    };
    pts.frustumCulled = false;
    pts.name = 'HearthSmoke';
    this.group.add(pts);
  }

  /**
   * Candlelight varies gently by household and dims during a blast.
   * @param nightness 0 = daylight (windows dark), 1 = full night
   */
  update(dt, elapsed, nightness = 1, disturbance = 0) {
    const base = clamp(nightness, 0, 1);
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

  dispose() { this.group.traverse((o) => o.geometry?.dispose()); }
}
