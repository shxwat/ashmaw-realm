/**
 * Material library.
 *
 * All surfaces come from here so the realm has one coherent look and one place
 * to retune it. Two shader injections do most of the heavy lifting:
 *
 *  · injectWind()   — world-space foliage/cloth sway, phase-locked globally
 *  · injectAmbient()— ash dusting on up-facing surfaces, wetness gloss, and a
 *                     per-fragment contribution from the dragon's fire light so
 *                     breath actually lights the village instead of faking it.
 */
import * as THREE from 'three';
import { makeCanopyAtlas } from './CanopyAtlas.js';
import { G } from './GlobalUniforms.js';
import { WIND_VERT_COMMON, WIND_BEGIN_VERTEX, AMBIENT_VERT_COMMON, AMBIENT_WORLDPOS, AMBIENT_FRAG_COMMON, AMBIENT_NORMAL, AMBIENT_COLOR, AMBIENT_ROUGHNESS, AMBIENT_EMISSIVE, FADE_FRAG_COMMON, FADE_CLIPPING, OBSIDIAN_COLOR, OBSIDIAN_EMISSIVE } from '../shaders/materials/patches.glsl.js';

/* ── injections ──────────────────────────────────────────────────────── */

/**
 * World-space wind displacement, corrected back into object space so shadows,
 * fog and normals downstream stay consistent.
 * `flexExpr` is GLSL evaluating to 0 (rigid root) … 1 (free tip).
 */
export function injectWind(mat, { flexExpr = 'aFlex', freq = 1.0, amp = 1.0 } = {}) {
  mat.userData.wind = { freq: { value: freq }, amp: { value: amp } };
  const prev = mat.onBeforeCompile;

  mat.onBeforeCompile = (shader, renderer) => {
    prev?.(shader, renderer);
    Object.assign(shader.uniforms, {
      uTime: G.uTime, uWindDir: G.uWindDir,
      uWindStrength: G.uWindStrength, uGustPhase: G.uGustPhase,
      uShockwave: G.uShockwave, uRoarWave: G.uRoarWave,
      uWindFreq: mat.userData.wind.freq,
      uWindAmp: mat.userData.wind.amp,
    });

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WIND_VERT_COMMON(flexExpr))
      .replace('#include <begin_vertex>', WIND_BEGIN_VERTEX(flexExpr));
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `wind_${flexExpr}_${key ? key() : mat.type}`;
  return mat;
}

/**
 * Environmental response every opaque surface shares.
 *  · ash settles on up-facing geometry (grows in ash storms / after eruption)
 *  · rain darkens albedo and sharpens roughness
 *  · the dragon's fire adds a proper distance-attenuated, N·L-shaded term
 */
export function injectAmbient(mat, {
  ashAmount = 1.0,
  wetAmount = 1.0,
  microNormal = 0.18,
  microScale = 0.075,
  grimeAmount = 0.18,
} = {}) {
  const prev = mat.onBeforeCompile;
  mat.userData.ambient = {
    ash: { value: ashAmount },
    wet: { value: wetAmount },
    microNormal: { value: microNormal },
    microScale: { value: microScale },
    grime: { value: grimeAmount },
  };

  mat.onBeforeCompile = (shader, renderer) => {
    prev?.(shader, renderer);
    Object.assign(shader.uniforms, {
      uAshLoad: G.uAshLoad, uWetness: G.uWetness,
      uFirePos: G.uFirePos, uFireIntensity: G.uFireIntensity, uFireColor: G.uFireColor,
      uEmberMood: G.uEmberMood, uTime: G.uTime,
      uAshAmount: mat.userData.ambient.ash,
      uWetAmount: mat.userData.ambient.wet,
      uMicroNormal: mat.userData.ambient.microNormal,
      uMicroScale: mat.userData.ambient.microScale,
      uGrimeAmount: mat.userData.ambient.grime,
    });

    // We need world position + world normal in the fragment stage.
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', AMBIENT_VERT_COMMON)
      .replace('#include <worldpos_vertex>', AMBIENT_WORLDPOS);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', AMBIENT_FRAG_COMMON)
      .replace('#include <normal_fragment_maps>', AMBIENT_NORMAL)
      // Albedo-stage effects.
      .replace('#include <color_fragment>', AMBIENT_COLOR)
      .replace('#include <roughnessmap_fragment>', AMBIENT_ROUGHNESS)
      // Additive fire lighting, applied after the standard lighting solve.
      .replace('#include <emissivemap_fragment>', AMBIENT_EMISSIVE);
  };

  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `amb_v2_${key ? key() : mat.type}`;
  return mat;
}

/**
 * Distance dissolve — dithered discard past `start`, fully gone by `end`.
 *
 * Built for grass. A blade tapers to a ~2 cm tip by design, which is
 * sub-pixel at any distance past a few dozen metres regardless of how the
 * blade is oriented — that's what was reading as bright vertical "streaks" in
 * wide/establishing shots: not a shading bug, just thin geometry aliasing once
 * its on-screen width drops below a pixel. A hard distance cutoff would pop;
 * a per-fragment dithered discard (screen-space hash vs. a smooth fade curve)
 * dissolves it instead, and costs nothing extra since it reuses hash12/
 * vWPos_x that injectAmbient already put in scope earlier in the same chain.
 */
export function injectDistanceFade(mat, { start = 60, end = 120 } = {}) {
  const prev = mat.onBeforeCompile;
  const u = { start: { value: start }, end: { value: end } };
  mat.userData.fade = u;

  mat.onBeforeCompile = (shader, renderer) => {
    prev?.(shader, renderer);
    Object.assign(shader.uniforms, { uFadeStart: u.start, uFadeEnd: u.end });

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FADE_FRAG_COMMON)
      .replace('#include <clipping_planes_fragment>', FADE_CLIPPING);
  };

  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `fade_${key ? key() : mat.type}`;
  return mat;
}

/* ── library ─────────────────────────────────────────────────────────── */

export class MaterialLibrary {
  constructor(textures, envMap) {
    this.T = textures;
    this.env = envMap;
    this.mats = {};
    this._build();
  }

  _std(name, { map, normalMap, roughnessMap, ...opts } = {}) {
    // Passing undefined for a texture slot makes three warn; omit instead.
    const params = { envMap: this.env, envMapIntensity: 0.72, ...opts };
    if (map) params.map = map;
    if (normalMap) params.normalMap = normalMap;
    if (roughnessMap) params.roughnessMap = roughnessMap;
    const m = new THREE.MeshStandardMaterial(params);
    m.name = name;
    this.mats[name] = m;
    return m;
  }

  _build() {
    const T = this.T;

    const clone = (t, r) => {
      if (!t) return t;
      const c = t.clone();
      c.repeat.set(r, r);
      c.needsUpdate = true;
      return c;
    };
    const set = (name, tex, repeat, opts = {}) => {
      const { ambient, ...materialOpts } = opts;
      const m = this._std(name, {
        map: clone(tex.map, repeat),
        normalMap: clone(tex.normalMap, repeat),
        roughnessMap: clone(tex.roughnessMap, repeat),
        ...materialOpts,
      });
      return injectAmbient(m, ambient ?? {});
    };

    set('stone',   T.stone,   1, { color: 0xb9b0a3, metalness: 0.0, roughness: 0.86, normalScale: new THREE.Vector2(0.37, 0.37), ambient: { microNormal: 0.095, microScale: 0.115, grimeAmount: 0.32 } });
    set('sandstone', T.sandstone ?? T.stone, 1, { color: 0xad9e8c, roughness: 0.93,
      normalScale: new THREE.Vector2(0.43, 0.43), ambient: { microNormal: 0.045, grimeAmount: 0.38 } });
    set('stoneDark', T.stone, 1, { color: 0x7f7b80, metalness: 0.0, roughness: 0.90, normalScale: new THREE.Vector2(0.36, 0.36), ambient: { microNormal: 0.09, microScale: 0.105, grimeAmount: 0.36 } });
    set('rock',    T.rock,    4, { color: 0x8f8982, metalness: 0.03, roughness: 0.82, normalScale: new THREE.Vector2(0.85, 0.85), ambient: { microNormal: 0.34, microScale: 0.15, grimeAmount: 0.34 } });
    set('basalt',  T.rock,    2, { color: 0x5f5960, metalness: 0.06, roughness: 0.78, normalScale: new THREE.Vector2(0.85, 0.85), ambient: { microNormal: 0.38, microScale: 0.14, grimeAmount: 0.28 } });
    set('dirt',    T.dirt,    6, { color: 0xb39773, roughness: 0.92, normalScale: new THREE.Vector2(1.35, 1.35), ambient: { microNormal: 0.18, microScale: 0.11, grimeAmount: 0.22 } });
    set('wood',    T.wood,    2, { color: 0x8c6745, roughness: 0.80, normalScale: new THREE.Vector2(0.29, 0.29), ambient: { microNormal: 0.065, microScale: 0.09, grimeAmount: 0.18 } });
    set('woodDark',T.wood,    3, { color: 0x493223, roughness: 0.86, normalScale: new THREE.Vector2(0.33, 0.33), ambient: { microNormal: 0.07, microScale: 0.10, grimeAmount: 0.24 } });
    set('thatch',  T.thatch,  2, { color: 0x8b7044, roughness: 0.96, normalScale: new THREE.Vector2(0.4, 0.4), ambient: { microNormal: 0.065, microScale: 0.13, grimeAmount: 0.12 } });
    set('tile',    T.tile,    2, { color: 0x6f2e23, roughness: 0.80, normalScale: new THREE.Vector2(0.38, 0.38), ambient: { microNormal: 0.06, microScale: 0.10, grimeAmount: 0.18 } });
    set('plaster', T.plaster, 2, { defines: { WEATHERED_PLASTER: 1 }, color: 0xb8aca0, normalScale: new THREE.Vector2(0.12, 0.12), roughness: 0.90, ambient: { microNormal: 0.055, microScale: 0.085, grimeAmount: 0.24 } });
    set('bark',    T.bark,    1, { color: 0x8f6a45, roughness: 0.88, normalScale: new THREE.Vector2(1.8, 1.8), ambient: { microNormal: 0.28, microScale: 0.12, grimeAmount: 0.18 } });

    // Statues get a slightly cooler, harder stone.
    set('statue',  T.stone,   1.5, { color: 0xa8a6ad, roughness: 0.76, metalness: 0.04, normalScale: new THREE.Vector2(1.25, 1.25), ambient: { microNormal: 0.18, microScale: 0.10, grimeAmount: 0.30 } });

    // Cloth for banners — lit from both sides.
    const cloth = this._std('cloth', {
      map: clone(T.cloth.map, 1),
      normalMap: clone(T.cloth.normalMap, 1),
      roughnessMap: clone(T.cloth.roughnessMap, 1),
      color: 0xba9a86, side: THREE.DoubleSide, roughness: 0.94,
      normalScale: new THREE.Vector2(0.15, 0.15),
    });
    injectAmbient(cloth, { ashAmount: 0.4 });
    injectWind(cloth, { flexExpr: 'uv.x', freq: 2.4, amp: 1.5 });

    // Foliage: double-sided cards with a hint of transmitted light.
    const foliage = this._std('foliage', {
      map: makeCanopyAtlas(),
      color: 0xffffff,
      roughness: 0.85, metalness: 0.0,
      side: THREE.DoubleSide, vertexColors: true,
      alphaTest: 0.38,
    });
    // Foliage uses its own baked branch colour; skip masonry micro-shading.
    injectWind(foliage, { flexExpr: 'aFlex', freq: 1.0, amp: 1.0 });

    // Grass needs its own wind amplitude: displacement is absolute (metres), so
    // sharing the trees' amp smears half-metre blades into 1.6 m arcs.
    const grass = this._std('grass', {
      color: 0xffffff,
      roughness: 0.9, metalness: 0.0,
      side: THREE.DoubleSide, vertexColors: true,
      envMapIntensity: 0.9,
    });
    injectAmbient(grass, { ashAmount: 0.5 });
    injectWind(grass, { flexExpr: 'aFlex', freq: 2.6, amp: 0.10 });
    injectDistanceFade(grass, { start: 60, end: 120 });

    // Trunks sway a little, from the same gust.
    const trunk = this._std('trunk', {
      map: clone(T.bark.map, 1),
      normalMap: clone(T.bark.normalMap, 1),
      roughnessMap: clone(T.bark.roughnessMap, 1),
      color: 0x78685b,
    });
    injectAmbient(trunk);
    injectWind(trunk, { flexExpr: 'aFlex', freq: 0.7, amp: 0.55 });

    // Dragon hide.
    //
    // Isolated by disabling terms one at a time: normalScale/normalStrength
    // were red herrings — killing the normal map entirely still left visible
    // speckle. Killing envMapIntensity is what made it vanish. Root cause is
    // the *roughness map*: T.scale bakes roughness ~0.3 at each scale centre
    // vs ~0.72 in the gaps, a 0.4 swing — under environment reflection, every
    // individual scale becomes its own tiny mirror at a different angle from
    // its neighbours, i.e. glitter. Dropping the roughness map for a flat
    // scalar (still textured for colour/normal, just not for gloss) removes
    // the per-scale mirror field; a low flat envMapIntensity keeps a believable
    // overall sheen without it separating into sparkle.
    const hide = this._std('hide', {
      map: clone(T.scale.map, 1),
      normalMap: clone(T.scale.normalMap, 1),
      color: 0x181417,
      metalness: 0.04,
      roughness: 0.68,
      envMapIntensity: 0.28,
      normalScale: new THREE.Vector2(1.0, 1.0),
      emissive: new THREE.Color(0x2a0804),
      emissiveIntensity: 0.42,
    });
    injectAmbient(hide, { ashAmount: 0.08, microNormal: 0.20, microScale: 0.18, grimeAmount: 0.06 });

    // Obsidian Counter-shading + Fiery Belly Embers + Rim Fresnel
    {
      const prevHide = hide.onBeforeCompile;
      hide.onBeforeCompile = (shader, renderer) => {
        prevHide(shader, renderer);
        Object.assign(shader.uniforms, { uSkyColor: G.uSkyColor, uTime: G.uTime });
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <color_fragment>', OBSIDIAN_COLOR)
          .replace('#include <emissivemap_fragment>', OBSIDIAN_EMISSIVE);
      };
      const key = hide.customProgramCacheKey.bind(hide);
      hide.customProgramCacheKey = () => `${key()}_cshade_v3`;
    }

    // Emissive helpers.
    this.mats.emberGlass = new THREE.MeshStandardMaterial({
      color: 0x2a1608, emissive: new THREE.Color(0xffb257), emissiveIntensity: 2.4,
      roughness: 0.35, metalness: 0.0,
    });
    this.mats.eyeGlow = new THREE.MeshBasicMaterial({ color: 0xffd27a, toneMapped: false });
    this.mats.hot = new THREE.MeshBasicMaterial({ color: 0xff7a28, toneMapped: false });

    // Metal for hinges, chains, statue swords.
    this._std('iron', { color: 0x6b6467, roughness: 0.48, metalness: 0.85, envMapIntensity: 1.0 });
  }

  get(name) { return this.mats[name]; }

  setEnv(envMap) {
    this.env = envMap;
    for (const m of Object.values(this.mats)) {
      if ('envMap' in m) { m.envMap = envMap; m.needsUpdate = true; }
    }
  }

  setWireframe(on) {
    for (const m of Object.values(this.mats)) if ('wireframe' in m) m.wireframe = on;
  }
}
