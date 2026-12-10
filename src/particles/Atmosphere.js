/**
 * Atmosphere — everything drifting in the air.
 *
 * All five systems (ash, embers, dust, wind streaks, leaves) share one GPU
 * particle design: positions live in a static attribute buffer and the *entire*
 * simulation happens in the vertex shader as a function of (seed, time). Nothing
 * is written back from the CPU, so 10k+ particles cost one draw call and zero
 * per-frame JS.
 *
 * Particles live inside a moving cell centred on the camera, wrapped with mod()
 * — so the air is always populated wherever you go, without ever allocating for
 * the whole 2.4km map.
 */
import * as THREE from 'three';
import { G } from '../materials/GlobalUniforms.js';
import { FIELD_VERT, FIELD_FRAG, RAIN_VERT, RAIN_FRAG } from '../shaders/fx/atmosphere.glsl.js';



function makeField({
  count, cell, sprite, mode, color, opacity, size, fall, turbulence, drift, blending,
  spinRange = Math.PI, nearFade = 110,
}) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 3);
  const sz = new Float32Array(count);
  const spin = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() * 2 - 1) * cell[0];
    pos[i * 3 + 1] = (Math.random() * 2 - 1) * cell[1];
    pos[i * 3 + 2] = (Math.random() * 2 - 1) * cell[2];
    seed[i * 3] = Math.random();
    seed[i * 3 + 1] = Math.random();
    seed[i * 3 + 2] = Math.random();
    sz[i] = size * (0.45 + Math.random() * 1.2);
    spin[i] = Math.random() * spinRange;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
  geo.setAttribute('aSpin', new THREE.BufferAttribute(spin, 1));

  const mat = new THREE.ShaderMaterial({
    vertexShader: FIELD_VERT, fragmentShader: FIELD_FRAG,
    uniforms: {
      uTime: G.uTime,
      uWindDir: G.uWindDir,
      uWindTravel: G.uWindTravel,
      uEmberMood: G.uEmberMood,
      uCameraPos: { value: new THREE.Vector3() },
      uCell: { value: new THREE.Vector3(...cell) },
      uFall: { value: fall },
      uTurbulence: { value: turbulence },
      uSizeScale: { value: 1 },
      uDrift: { value: drift },
      uSprite: { value: sprite ?? null },
      uMode: { value: mode },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uSpawnJitter: { value: 1 },
      uNearFade: { value: nearFade },
      uSkyTint: G.uFogColor,
    },
    transparent: true,
    depthWrite: false,
    blending: blending ?? THREE.NormalBlending,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

export class Atmosphere {
  constructor(materials, settings) {
    this.group = new THREE.Group();
    this.group.name = 'Atmosphere';
    this.fields = {};

    const T = materials.T;

    // Fallout flecks use smaller points than the airborne dust clouds.
    this.fields.ash = makeField({
      count: settings.ashCount, cell: [700, 340, 700], sprite: T.smoke, mode: 0,
      color: 0x8a8781, opacity: 0.12, size: 1.5, fall: 4.2, turbulence: 0.58, drift: 5.5, nearFade: 28,
    });

    // Embers rising off the lava, blown downwind.
    this.fields.ember = makeField({
      count: settings.emberCount, cell: [420, 200, 420], sprite: null, mode: 1,
      color: 0xff7a2a, opacity: 0.60, size: 2.1, fall: -7.5, turbulence: 0.55, drift: 7.0,
      blending: THREE.AdditiveBlending,
    });

    // Fine dust close to the ground — reads as scale.
    this.fields.dust = makeField({
      count: settings.dustCount, cell: [260, 90, 260], sprite: T.glow, mode: 0,
      color: 0xb8a390, opacity: 0.10, size: 1.7, fall: 1.2, turbulence: 0.4, drift: 3.0,
      blending: THREE.AdditiveBlending,
    });

    // Wind streaks — long, faint, fast. Sells air movement in a storm.
    this.fields.wind = makeField({
      count: settings.windCount, cell: [340, 180, 340], sprite: null, mode: 2,
      color: 0xcfd6e0, opacity: 0.0, size: 46, fall: 0.4, turbulence: 0.25, drift: 26.0,
      blending: THREE.AdditiveBlending, spinRange: 0.6,
    });

    // Leaves torn off the forest.
    this.fields.leaf = makeField({
      count: settings.leafCount, cell: [240, 70, 240], sprite: T.leaf, mode: 3,
      color: 0xffffff, opacity: 0.55, size: 3.2, fall: 4.0, turbulence: 0.85, drift: 6.0,
      spinRange: Math.PI * 2,
    });

    for (const f of Object.values(this.fields)) this.group.add(f);
    this.setWeather({ ash: 0.35, ember: 1, dust: 1, wind: 0, leaf: 0.6 });
  }

  /** Per-field opacity multipliers, driven by the weather system. */
  setWeather({ ash, ember, dust, wind, leaf }) {
    this._base = this._base ?? {};
    // Hard caps. Weather multipliers stack (ash storm × eruption boost reached
    // 6.6×), and past 1.0 a soft smoke sprite stops being soft — it draws as an
    // opaque disc. Which is exactly what the eruption sky filled up with.
    const set = (k, v, base, cap) => {
      if (v == null) return;
      const o = Math.min(base * v, cap);
      this._base[k] = o;
      this.fields[k].material.uniforms.uOpacity.value = o;
    };
    set('ash', ash, 0.24, 0.42);
    set('ember', ember, 0.60, 0.85);
    set('dust', dust, 0.14, 0.26);
    set('wind', wind, 0.30, 0.40);
    set('leaf', leaf, 0.55, 0.70);
  }

  update(dt, camera) {
    for (const f of Object.values(this.fields)) {
      f.material.uniforms.uCameraPos.value.copy(camera.position);
    }
    // Leaves and dust belong to the ground layer. The wrap cell follows the
    // camera, so without this they'd swarm around you at 400 m — reading as
    // bats, not litter. Fade them out with altitude instead.
    const alt = camera.position.y;
    const ground = 1 - Math.min(1, Math.max(0, (alt - 90) / 130));
    this.fields.leaf.material.uniforms.uOpacity.value = this._base.leaf * ground;
    this.fields.dust.material.uniforms.uOpacity.value = this._base.dust * ground;
  }

  dispose() {
    for (const f of Object.values(this.fields)) { f.geometry.dispose(); f.material.dispose(); }
  }
}

/* ── rain ─────────────────────────────────────────────────────────────── */

export class Rain {
  constructor(settings) {
    const count = settings.rainCount;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const len = new Float32Array(count);
    const cell = [220, 160, 220];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() * 2 - 1) * cell[0];
      pos[i * 3 + 1] = (Math.random() * 2 - 1) * cell[1];
      pos[i * 3 + 2] = (Math.random() * 2 - 1) * cell[2];
      seed[i] = Math.random();
      len[i] = 2.4 + Math.random() * 5.5;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.setAttribute('aLen', new THREE.BufferAttribute(len, 1));

    // Drops are line segments stretched along their velocity — points can't
    // convey rain speed, streaks can.
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: G.uTime,
        uCameraPos: { value: new THREE.Vector3() },
        uCell: { value: new THREE.Vector3(...cell) },
        uWindDir: G.uWindDir,
        uWindStrength: G.uWindStrength,
        uOpacity: { value: 0 },
        uSpeed: { value: 78 },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.name = 'Rain';
    this.group = this.points;
    this.strength = 0;
  }

  setStrength(v) {
    this.strength = v;
    this.points.material.uniforms.uOpacity.value = v * 0.55;
    this.points.visible = v > 0.01;
  }

  update(dt, camera) {
    this.points.material.uniforms.uCameraPos.value.copy(camera.position);
  }

  dispose() { this.points.geometry.dispose(); this.points.material.dispose(); }
}
