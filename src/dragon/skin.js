/**
 * Emberwyrm materials: the procedural scale textures, the hide and the wing
 * membrane, plus the resources every dragon instance shares.
 */
import * as THREE from 'three';
import { TAU, clamp, smoothstep } from '../utils/MathX.js';
import { G } from '../materials/GlobalUniforms.js';
import { HIDE_VERT_COMMON, HIDE_BEGIN_VERTEX, HIDE_FRAG_COMMON, HIDE_COLOR, HIDE_ROUGHNESS, HIDE_NORMAL, HIDE_LIGHTS_END, MEMBRANE_VERT_COMMON, MEMBRANE_BEGIN_VERTEX, MEMBRANE_FRAG_COMMON, MEMBRANE_COLOR, MEMBRANE_LIGHTS_END, MEMBRANE_EMISSIVE } from '../shaders/dragon/skin.glsl.js';
import { gauss, hash, C_DORSAL } from './anatomy.js';
import { finish, bladeGeometry, buildSkull, buildJaw, buildSpade, buildEyes } from './geometry.js';

/* ── shared resources (built once, used by every dragon) ─────────────── */

let SHARED = null;
export function shared() {
  if (SHARED) return SHARED;
  const tex = scaleTextures();
  // A limb bone: muscled toward its base, slim through the shaft, a slight
  // knuckle at the far end. Unit length along +y, scaled per instance.
  const prof = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    prof.push(new THREE.Vector2(1.12 - 0.34 * smoothstep(0, 0.55, t) + 0.06 * gauss((t - 1) / 0.1), t));
  }
  const boneGeo = finish(new THREE.LatheGeometry(prof, 9), C_DORSAL, 0.3);
  const knuckleGeo = finish(new THREE.SphereGeometry(1, 10, 8), C_DORSAL, 0.3);
  SHARED = {
    hide: hideMaterial(tex),
    membrane: membraneMaterial(),
    eye: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.17, envMapIntensity: 0.6, emissive: 0x4e1904, emissiveIntensity: 0.1 }),
    skull: buildSkull(),
    jaw: buildJaw(),
    blade: bladeGeometry(),
    spade: buildSpade(),
    bone: boneGeo,
    knuckle: knuckleGeo,
    eyes: buildEyes(),
    legs: null,
  };
  return SHARED;
}

/**
 * The scale texture: staggered rows of overlapping lobes with jittered size
 * and position on a gently warped lattice, so it tiles without reading as a
 * grid. Height → Sobel normal map; the same height also gives a cavity map
 * that darkens and roughens the gaps between scales.
 */
function scaleTextures() {
  const N = 512, COLS = 10, ROWS = 12;
  const h = new Float32Array(N * N);
  const rnd = (c, r, k) => hash(((c + COLS) % COLS) * 17.13 + ((r + ROWS) % ROWS) * 59.7 + k * 7.31);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let u = x / N, v = y / N;
      u += 0.012 * Math.sin(v * TAU * 2 + 1.3) + 0.006 * Math.sin(v * TAU * 5);
      v += 0.010 * Math.sin(u * TAU * 3 + 0.4);
      const gx = u * COLS, gy = v * ROWS;
      const r0 = Math.floor(gy);
      let best = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const r = r0 + dr;
        const off = (((r % 2) + 2) % 2) * 0.5;
        const c0 = Math.floor(gx - off);
        for (let dc = -1; dc <= 1; dc++) {
          const c = c0 + dc;
          const cx = c + off + 0.5 + (rnd(c, r, 1) - 0.5) * 0.22;
          const cy = r + 0.5 + (rnd(c, r, 2) - 0.5) * 0.2;
          const rad = 0.8 + (rnd(c, r, 3) - 0.5) * 0.2;
          const dx = (gx - cx) / 0.78, dy = (gy - cy) / 1.05;
          const d = Math.sqrt(dx * dx + dy * dy) / rad;
          if (d >= 1) continue;
          // Each scale tilts up toward its free (+y) edge and has a keel.
          const lobe = smoothstep(1.0, 0.86, d);
          const tilt = 0.5 + 0.5 * clamp((gy - cy) / rad + 0.2, -1, 1);
          const keel = 0.12 * gauss(dx / 0.22);
          const hh = lobe * (0.3 + 0.6 * tilt + keel) * (0.86 + 0.28 * rnd(c, r, 4)) + (gy - cy) * 0.06;
          if (hh > best) best = hh;
        }
      }
      h[y * N + x] = best;
    }
  }
  const nrm = new Uint8Array(N * N * 4);
  const cav = new Uint8Array(N * N * 4);
  const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 4.0;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 4.0;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * N + x) * 4;
      nrm[i] = (-dx / l * 0.5 + 0.5) * 255;
      nrm[i + 1] = (-dy / l * 0.5 + 0.5) * 255;
      nrm[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      nrm[i + 3] = 255;
      const c = smoothstep(0.05, 0.5, at(x, y)) * 255;
      cav[i] = cav[i + 1] = cav[i + 2] = c; cav[i + 3] = 255;
    }
  }
  const mk = (data) => {
    const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  return { normal: mk(nrm), cavity: mk(cav) };
}

/** Obsidian hide: vertex-coloured, scaled, belly-plated, lit by the breath. */
function hideMaterial(tex) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    normalMap: tex.normal,
    normalScale: new THREE.Vector2(0.64, 0.64),
    roughness: 0.76,
    metalness: 0.0,
    envMapIntensity: 0.44,
  });
  mat.name = 'dragonHide';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uDgCavity: { value: tex.cavity },
      uDgFirePos: G.uFirePos,
      uDgFireColor: G.uFireColor,
      uDgFire: G.uFireIntensity,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', HIDE_VERT_COMMON)
      .replace('#include <begin_vertex>', HIDE_BEGIN_VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', HIDE_FRAG_COMMON)
      .replace('#include <color_fragment>', HIDE_COLOR)
      .replace('#include <roughnessmap_fragment>', HIDE_ROUGHNESS)
      .replace('#include <normal_fragment_maps>', HIDE_NORMAL)
      .replace('#include <lights_fragment_end>', HIDE_LIGHTS_END);
  };
  mat.customProgramCacheKey = () => 'dragonHide_v3';
  return mat;
}

/** Wing membrane: dark leather that lets a little light through when backlit. */
function membraneMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x322016,
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
    envMapIntensity: 0.16,
  });
  mat.name = 'dragonMembrane';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uDgSunDir: G.uSunDir,
      uDgSunColor: G.uSunColor,
      uDgFirePos: G.uFirePos,
      uDgFireColor: G.uFireColor,
      uDgFire: G.uFireIntensity,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', MEMBRANE_VERT_COMMON)
      .replace('#include <begin_vertex>', MEMBRANE_BEGIN_VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', MEMBRANE_FRAG_COMMON)
      .replace('#include <color_fragment>', MEMBRANE_COLOR)
      .replace('#include <lights_fragment_end>', MEMBRANE_LIGHTS_END)
      .replace('#include <emissivemap_fragment>', MEMBRANE_EMISSIVE);
  };
  mat.customProgramCacheKey = () => 'dragonMembrane_v6';
  return mat;
}
