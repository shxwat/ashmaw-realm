/**
 * App — the composition root.
 *
 * The landscape is rendered by `render/Realm.js` (one ray per pixel against a
 * baked height field, plus marched participating media). Creatures and landmarks share the terrain depth buffer and atmosphere.
 *
 * Build order:
 *   1. renderer
 *   2. realm (bakes the height field — the slow step, so it yields)
 *   3. creature materials + environment
 *   4. dragon, flight, fire
 *   5. events, post, camera, UI
 */
import * as THREE from 'three';
import { gsap } from 'gsap';
import { bus, EV } from './EventBus.js';
import { Settings, detectTier } from './Settings.js';
import { PerfMonitor } from './PerfMonitor.js?v=smooth-real';
import { buildTextures, loadScannedSurfaces } from '../materials/ProceduralTextures.js';
import { MaterialLibrary } from '../materials/MaterialLibrary.js';
import { G, tickGlobals } from '../materials/GlobalUniforms.js';
import { Realm } from '../render/Realm.js?v=real3';
import { Dragon } from '../dragon/Dragon.js?v=realm-fire-roofs';
import { DragonAnimator } from '../dragon/DragonAnimator.js';
import { Flight } from '../dragon/Flight.js?v=realm-fire-roofs';
import { FireBreath } from '../dragon/FireBreath.js?v=smooth-real';
import { PostFX } from '../effects/PostFX.js?v=real3';
import { CameraRig } from '../camera/CameraRig.js?v=travel';
import { CinematicDirector } from '../camera/CinematicDirector.js?v=eruption';
import { Lightning } from '../events/Lightning.js?v=crater-detail';
import { Eruption } from '../events/Eruption.js?v=crater-detail';
import { SoundEngine } from '../audio/SoundEngine.js?v=crater-detail';
import { UI } from '../ui/UI.js?v=travel';
import { Castle } from '../structures/Castle.js?v=realm-fire-roofs';
import { Village } from '../structures/Village.js?v=real3';
import { Ruins } from '../structures/Ruins.js';
import { Props } from '../structures/Props.js?v=smooth-real';
import { Forest } from '../world/Vegetation.js?v=smooth-real';
import { Rocks } from '../world/Rocks.js';
import { makeRng } from '../utils/Noise.js';
import { Water } from '../world/Water.js?v=real3';
import { Atmosphere } from '../particles/Atmosphere.js?v=atmosphere';

const nextFrame = () => new Promise(resolve => {
  if (document.hidden) {
    setTimeout(resolve, 0);
    return;
  }
  const frame = requestAnimationFrame(() => {
    clearTimeout(fallback);
    resolve();
  });
  const fallback = setTimeout(() => {
    cancelAnimationFrame(frame);
    resolve();
  }, 60);
});

/** Internal render height and marching budgets per tier. */
const RENDER = {
  low:    { lines: 600,  vol: 0.40, steps: 44, quality: 0.2 },
  medium: { lines: 760,  vol: 0.50, steps: 56, quality: 0.5 },
  high:   { lines: 940,  vol: 0.50, steps: 72, quality: 1.0 },
  ultra:  { lines: 1200, vol: 0.60, steps: 88, quality: 1.0 },
};

/**
 * Light. One sun on an arc and a handful of numbers; the sky, the ambient,
 * the fog colour and the reflections all follow from where the sun is.
 */
export const MOODS = {
  daylight: 12 / 24,
  golden: 1030 / 1440,
  dusk: 1101 / 1440,
  blue: 19 / 24,
  night: 22 / 24,
};
export const MOOD_KEYS = Object.keys(MOODS);
const AIR = {
  // Real sea air: a few percent of haze per kilometre is what tells the eye
  // a mountain is two kilometres away and not a model on a table.
  clear: { fog: 0.000105, haze: 0.34, ash: 0, wind: 0.76 },
  ashfall: { fog: 0.00044, haze: 1.40, ash: 1, wind: 1.26 },
};

const LATITUDE = 0.72, DECLINATION = 0.16;
const sinLat = Math.sin(LATITUDE), cosLat = Math.cos(LATITUDE);
const sinDec = Math.sin(DECLINATION), cosDec = Math.cos(DECLINATION);
const angleAt = (time) => (time - 0.5) * (2 * Math.PI);
const northAt = (ha) => cosLat * sinDec - sinLat * cosDec * Math.cos(ha);
const goldenAngle = angleAt(MOODS.golden);
const islandRotation = 2.55 - Math.atan2(northAt(goldenAngle), -cosDec * Math.sin(goldenAngle));

function skyDirection(time, out) {
  const ha = angleAt(time);
  const up = sinLat * sinDec + cosLat * cosDec * Math.cos(ha);
  const yaw = Math.atan2(northAt(ha), -cosDec * Math.sin(ha)) + islandRotation;
  const horizon = Math.sqrt(1 - up * up);
  return out.set(horizon * Math.cos(yaw), up, horizon * Math.sin(yaw));
}

export class App {
  constructor({ canvas, context, onProgress, compatibility = false }) {
    this.canvas = canvas;
    this.context = context;
    this.onProgress = onProgress ?? (() => {});
    this.compatibility = compatibility;
    this.settings = new Settings(compatibility ? 'low' : detectTier(context));
    if (compatibility) {
      this.settings.post.bloom = false;
      this.settings.post.godrays = false;
      this.settings.post.aa = 'none';
    }
    this.paused = false;
    this.clock = new THREE.Clock();
    this.elapsed = 0;
    this._raf = 0;
    this.light = { time: MOODS.golden, exposure: 0.78 };
    this.airLight = { ...AIR.clear };
    this._sunDirection = new THREE.Vector3();
    this._moonDirection = new THREE.Vector3();
    this.moodKey = 'golden';
  }

  /* ── build ────────────────────────────────────────────────────────── */

  _pixelRatio() {
    const r = RENDER[this.settings.tier] ?? RENDER.high;
    const dpr = devicePixelRatio || 1;
    const base = Math.min(dpr, r.lines / Math.max(innerHeight, 1));
    // The adaptive scale may climb above the tier's line budget, up to the
    // panel's own density, when the GPU has the time to spare.
    if (this.perf) this.perf.maxScale = Math.max(1, dpr / base);
    return Math.min(dpr, base * (this.perf?.scale ?? 1));
  }

  async build() {
    const S = this.settings;
    const R = RENDER[S.tier] ?? RENDER.high;
    const step = async (t, label, fn) => {
      this.onProgress(t, label);
      await nextFrame();
      return fn();
    };

    await step(0.10, 'Forging the renderer', () => {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas, context: this.context, antialias: false,
        stencil: false, depth: true, alpha: false,
      });
      const nativeRatio = this._pixelRatio();
      const pixels = innerWidth * innerHeight * nativeRatio * nativeRatio;
      this.perf = new PerfMonitor(this.renderer, pixels > 1_500_000);
      this.perf.onScale = () => this._applyRenderBudget();
      this.renderer.setPixelRatio(this._pixelRatio());
      this.renderer.setSize(innerWidth, innerHeight, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 0.62;
      this.renderer.shadowMap.enabled = !this.compatibility;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.info.autoReset = false;

      this.scene = new THREE.Scene();
    });

    await step(0.16, 'Raising the mountain', async () => {
      this.realm = new Realm(this.renderer, { volScale: R.vol, quality: R.quality });
      this.realm.U.uVolSteps.value = R.steps;
      await this.realm.build({
        yieldFn: nextFrame,
        onProgress: (k) => this.onProgress(0.16 + k * 0.5, 'Raising the mountain'),
      });
      this._applyLight(true);
    });

    await step(0.70, 'Weaving hide and scale', async () => {
      this.textures = buildTextures();
      await loadScannedSurfaces(this.textures);
      this.realm.setSurfaceTextures(this.textures.rock, this.textures.woodland);
      const env = this.realm.updateEnvironment(0, true);
      this.scene.environment = env;
      this.materials = new MaterialLibrary(this.textures, env);
      this.materials.T = this.textures;
      this.materials.env = env;
      this.materials.setEnv(env);

      // Focus the shadow map on the part of the valley the viewer can inspect.
      this.sun = new THREE.DirectionalLight(0xffffff, 1);
      this.sun.castShadow = true;
      this.realm.sunLight = this.sun;
      this.sun.shadow.mapSize.set(S.shadowMap, S.shadowMap);
      const c = this.sun.shadow.camera;
      c.left = c.bottom = -290; c.right = c.top = 290; c.near = 1; c.far = 2200;
      this._shadowX = new THREE.Vector3();
      this._shadowY = new THREE.Vector3();
      this.sun.shadow.bias = -0.0006;
      this.sun.shadow.normalBias = 0.28;
      this.scene.add(this.sun, this.sun.target);
      this.skyFill = new THREE.HemisphereLight(0xb4ccf1, 0x38251c, 0.16);
      this.scene.add(this.skyFill);

      // Crater light falls off with distance, so it cannot tint the village.
      this.under = new THREE.PointLight(0xff762b, 0, 780, 2);
      this.under.position.copy(this.realm.vent);
      this.under.position.y += 43;
      this.scene.add(this.under);

      // Lightning.
      this.strikeLight = new THREE.PointLight(0xcfe0ff, 0, 2600, 1.4);
      this.scene.add(this.strikeLight);
    });

    await step(0.76, 'Settling the valley', () => {
      const detail = { ...S, treeCount: Math.min(650, S.treeCount), smokeCount: Math.min(120, S.smokeCount) };
      this.castle = new Castle(this.materials, detail);
      this.village = new Village(this.materials, detail);
      this.ruins = new Ruins(this.materials, detail);
      this.props = new Props(this.materials, detail, this.village);
      this.forest = new Forest(this.materials, detail, this.village.plots);
      this.water = new Water(this.materials, detail);
      this.talus = new THREE.Group();
      const rng = makeRng(8026);
      for (const [x, z, radius] of [[-375, 385, 48], [-214, 279, 36],
        [-329, -131, 81], [-389, -288, 64], [419, 122, 31]]) {
        this.talus.add(Rocks.scree(this.materials, rng, x, z, radius, 14));
      }
      // Sparse world-space motes break up the foreground during ashfall and
      // eruptions, without adding another fullscreen effect.
      this.air = new Atmosphere(this.materials, {
        ashCount: 360, emberCount: 100, dustCount: 120, windCount: 0, leafCount: 0,
      });
      this.scene.add(this.castle.group, this.village.group, this.ruins.group,
        this.props.group, this.forest.group, this.water.group, this.air.group, this.talus);
    });

    await step(0.84, 'Waking the Emberwyrm', () => {
      this.perch = this.castle.perch;
      this.target = this.village.plaza;
      const places = { castle: this.castle, village: this.village };

      const dragon = new Dragon(this.materials, S);
      dragon.setScale(1.35);
      this.scene.add(dragon.group);
      const animator = new DragonAnimator(dragon, places);
      this.fire = new FireBreath(S);
      this.scene.add(this.fire.group, this.fire.lights);

      animator.onBreath = (duration) => {
        this.fire.ignite({
          origin: dragon.mouth.position.clone(),
          dir: dragon.mouthDir?.clone() ?? new THREE.Vector3(0, -1, 0),
          duration, length: 190,
        });
      };
      this.dragon = { dragon, animator };
      this.places = places;

      this.flight = new Flight(this.materials, S);
      this.scene.add(this.flight.group);
    });

    await step(0.90, 'Charging the sky', () => {
      this.lightning = new Lightning({ lights: { strike: this.strikeLight } });
      this.scene.add(this.lightning.group);
      this.eruption = new Eruption({ realm: this.realm, lightning: this.lightning, quality: S.tier });
      this.scene.add(this.eruption.ejecta.mesh);


    });

    await step(0.94, 'Mounting the lens', () => {
      this.rig = new CameraRig(this.canvas, { aspect: innerWidth / innerHeight, village: this.village });
      // Double-click anywhere on the island to go there: orbit and free
      // flight glide to it, walking steps out onto it, and the cinematic
      // hands over to orbit around the picked spot.
      this.canvas.addEventListener('dblclick', (e) => {
        if (!this.started) return;
        const hit = this.rig.pick(e.clientX, e.clientY, this.canvas);
        if (!hit) return;
        if (this.rig.mode === 'walk') {
          // A house or the lava itself: step back toward the eye until
          // there is somewhere to stand.
          const p = hit.point;
          for (let i = 0; i < 60; i++) {
            if (this.rig.walk.teleport(p.x, p.z)) break;
            p.addScaledVector(hit.dir, -1.5);
          }
          return;
        }
        if (this.rig.mode === 'cinematic' || this.rig.mode === 'follow') this.setCameraMode('orbit');
        this.rig.travelTo(hit.point, hit.dir);
      });
      this.camera = this.rig.camera;
      this.camera.near = 1; this.camera.far = 40000;
      this.camera.updateProjectionMatrix();

      this.post = new PostFX(this.renderer, this.scene, this.camera, S, this.materials, this.realm);

      this.director = new CinematicDirector(this.rig, {
        dragon: this.dragon, eruption: this.eruption, village: this.village, sunDir: this.realm.sunDir,
      });

      this.sound = new SoundEngine({
        getListener: () => this.camera,
        getSurge: () => this.eruption.surge,
        getBurning: () => 0,
      });

      this._roar = null;
      bus.on(EV.ROAR, ({ origin }) => { this._roar = { origin: origin.clone(), t: 0 }; });

      this.ui = new UI(this);
      bus.emit(EV.TIME_OF_DAY, { t: this.light.time, key: this.moodKey });
      bus.emit(EV.QUALITY, { tier: S.tier, settings: S });

      addEventListener('resize', () => this._resize(), { passive: true });
      document.addEventListener('visibilitychange', () => {
        if (this._pace) this._pace.last = -1;
      });
    });

    await step(0.97, 'Preparing the opening', async () => {
      const opening = this.director.shots[0];
      this.camera.position.copy(opening.from);
      this.rig.focus.copy(opening.look);
      this.rig.setDesired(opening.from, opening.look, { fov: opening.fov });
      this.rig.fov = this.camera.fov = opening.fov;
      this.camera.updateProjectionMatrix();
      this._updateScene(1 / 60);
      this.onProgress(0.975, 'Compiling shaders');
      await this._warmShaders();
      this.onProgress(0.98, 'Rendering the opening');
      this._renderScene(1 / 60);
      const gl = this.renderer.getContext();
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (fence) {
        try {
          gl.flush();
          const deadline = performance.now() + 650;
          let status;
          do {
            await nextFrame();
            status = gl.clientWaitSync(fence, 0, 0);
          } while (status === gl.TIMEOUT_EXPIRED && performance.now() < deadline);
        } finally {
          gl.deleteSync(fence);
        }
      }
    });

    return this;
  }

  /**
   * Compile every program the show can ever need before the curtain lifts.
   * Fire, ejecta, lightning bolts and far LOD tiles start hidden, so without
   * this their first appearance compiles a shader mid-shot and drops frames.
   * Everything is forced visible and unculled for one frame (shadow pass
   * included, which is where the depth variants come from), then restored.
   */
  async _warmShaders() {
    const touched = [];
    this.scene.traverse((o) => {
      touched.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    try {
      // KHR_parallel_shader_compile lets the driver build these off-thread.
      await this.renderer.compileAsync(this.scene, this.camera);
      this.renderer.shadowMap.needsUpdate = true;
      this._renderScene(1 / 60);
      await nextFrame();
    } catch (err) {
      console.warn('Shader warm-up skipped', err);
    } finally {
      for (const [o, visible, culled] of touched) { o.visible = visible; o.frustumCulled = culled; }
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  /* ── light ────────────────────────────────────────────────────────── */

  _applyLight(force = false) {
    this.realm.setSun(skyDirection(this.light.time, this._sunDirection));
    // A bright moon opposite the late sun rises into the evening sky.
    skyDirection(this.light.time - 0.47, this._moonDirection);
    const U = this.realm.U;
    U.uMoonDir.value.copy(this._moonDirection);
    const day = THREE.MathUtils.smoothstep(this._sunDirection.y, 0.0, 0.66);
    const night = 1 - THREE.MathUtils.smoothstep(this._sunDirection.y, -0.22, 0.0);
    this.light.exposure = 1.04 - day * 0.36 + night * 0.75;
    const air = this.airLight;
    U.uFog.value.set(air.fog, 0.0026 - air.ash * 0.0008, 0.18 - air.ash * 0.09);
    U.uHaze.value = air.haze;
    U.uAsh.value = air.ash;
    G.uWindStrength.value = air.wind;
    G.uAshLoad.value = 0.14 + air.ash * 0.48;
    U.uWind.value.y = 4.5 * air.wind;
    if (force) this.realm._skyDirty = true;
    const changed = this.realm.updateSky();
    G.uSunDir.value.copy(this.realm.keyDirection);
    return changed;
  }

  setWeather(key) {
    if (Object.hasOwn(AIR, key)) {
      this.setAir(key);
      return;
    }
    const time = MOODS[key];
    if (!Number.isFinite(time)) return;
    this.moodKey = key;
    gsap.killTweensOf(this.light);
    if (this.paused) {
      this.light.time = time;
      bus.emit(EV.TIME_OF_DAY, { t: time, key });
      return;
    }
    gsap.to(this.light, {
      time, duration: 1.45, ease: 'sine.inOut',
      onUpdate: () => bus.emit(EV.TIME_OF_DAY, { t: this.light.time, key }),
      onComplete: () => {
        this.light.time = time;
        bus.emit(EV.TIME_OF_DAY, { t: time, key });
      },
    });
  }

  setAir(key) {
    if (!Object.hasOwn(AIR, key)) return;
    gsap.killTweensOf(this.airLight);
    if (this.paused) Object.assign(this.airLight, AIR[key]);
    else gsap.to(this.airLight, { ...AIR[key], duration: 1.8, ease: 'sine.inOut' });
    bus.emit(EV.WEATHER, { key });
  }

  setTimeOfDay(v) {
    if (!Number.isFinite(v)) return;
    gsap.killTweensOf(this.light);
    this.light.time = THREE.MathUtils.clamp(v, 0, 1);
    this.moodKey = null;
    bus.emit(EV.TIME_OF_DAY, { t: this.light.time, key: null });
  }

  nudgeTime(d) {
    this.setTimeOfDay(this.light.time + d);
  }

  /* ── loop ─────────────────────────────────────────────────────────── */

  start() {
    this.started = true;
    this.clock.start();
    this.setCameraMode('cinematic');
    // Frame timing comes from the rAF timestamp, which is aligned to the
    // display's vsync, rather than from performance.now() inside the frame,
    // which carries the jitter of whatever ran before it.
    this._pace = { last: -1, refresh: 1 / 60, samples: [], half: false, skip: false, late: 0, probe: 0 };
    const loop = (now) => {
      this._raf = requestAnimationFrame(loop);
      this._tick(now);
    };
    this._raf = requestAnimationFrame(loop);
  }

  /**
   * Vsync-quantised timing and frame pacing.
   *
   * On a 120 Hz panel a frame that costs 10–14 ms alternates between one and
   * two refreshes, and that uneven cadence reads as judder even at a high
   * average rate. When that happens the loop locks to every second refresh,
   * a perfectly even 60 fps, and periodically probes whether full rate holds.
   */
  _tick(now) {
    const P = this._pace;
    if (P.last < 0) { P.last = now; return; }
    if (P.half && (P.skip = !P.skip)) return;
    const raw = (now - P.last) / 1000;
    P.last = now;
    if (document.hidden || raw > 0.25) { this._frame(1 / 60, raw); return; }

    // The display interval is the shortest interval seen recently.
    P.samples.push(raw);
    if (P.samples.length > 90) P.samples.shift();
    let min = Infinity;
    for (const v of P.samples) if (!P.half && v < min) min = v;
    if (!P.half && P.samples.length >= 30) {
      const hz = 1 / min;
      P.refresh = hz > 100 ? 1 / 120 : hz > 80 ? 1 / 90 : hz > 70 ? 1 / 75 : 1 / 60;
    }
    const target = P.refresh * (P.half ? 2 : 1);
    // Snap to whole refresh intervals so motion advances in equal steps.
    const steps = Math.max(1, Math.round(raw / P.refresh));
    const dt = Math.abs(raw - steps * P.refresh) < P.refresh * 0.35 ? steps * P.refresh : raw;

    if (P.refresh < 1 / 85) {
      P.late = P.late * 0.96 + (raw > target * 1.45 ? 0.04 : 0);
      P.probe += raw;
      if (!P.half && P.late > 0.12) { P.half = true; P.late = 0; P.probe = 0; P.samples.length = 0; }
      else if (P.half && P.probe > 12) { P.half = false; P.late = 0.06; P.samples.length = 0; }
    }
    this._frame(dt, raw, target);
  }

  _postCtx() {
    const U = this.realm.U;
    const sunWorld = this.realm.sunDir.clone().multiplyScalar(20000).add(this.camera.position);
    return {
      sunWorld: this.realm.sunDir.y > -0.03 ? sunWorld : null,
      fireWorld: this.fire.group.visible ? G.uFirePos.value.clone() : null,
      fireStrength: G.uFireIntensity.value,
      ventWorld: this.realm.vent,
      ventStrength: 0.10 + this.eruption.surge * 0.55,
      focusTarget: this.rig.focus,
      mood: {
        exposure: this.light.exposure * (1 - 0.22 * this.eruption.surge),
        contrast: 1.02, saturation: 1.01, vignette: 0.25,
        bloom: (this.rig.mode === 'walk' ? 0.075 : 0.13) + 0.09 * this.eruption.surge + 0.07 * U.uNight.value,
        bloomRadius: 0.43, bloomThreshold: 1.4,
        godRays: this.rig.mode === 'walk' ? 0.17 : 0.42,
        lift: 0x05060a, shadowTint: 0x3d4b60, highlightTint: 0xfff7eb,
      },
    };
  }

  _frame(step, raw = step, target = 1 / 60) {
    this.renderer.info.reset();
    const renderDt = Math.min(step, 1 / 20);
    const dt = this.paused ? 0 : renderDt;
    if (dt > 0) {
      this._updateScene(dt);
    } else {
      if (this._applyLight()) {
        this._syncSunLight();
        this._positionSunShadow();
        this.renderer.shadowMap.needsUpdate = true;
        this.village.update(0, this.elapsed, this.realm.U.uNight.value, this.eruption.surge);
      }
      this._syncEnvironment(renderDt);
    }
    this._renderScene(dt, renderDt);
    if (!this.paused) {
      this.perf.update(Math.max(raw, 1e-4), target);
      // Apply a queued resolution change on a cut, where the one long frame
      // and the change in sharpness are both hidden by the jump in camera.
      const P = this.perf;
      if (P.pending) {
        const cut = this.director.playing && this.director.index !== this._lastShot;
        const free = !this.director.playing;
        if (cut || P._pendingAge > (free ? 1.5 : 8)) P.flush();
      }
      this._lastShot = this.director.index;
    }
  }

  _updateScene(dt) {
    this.elapsed += dt;
    tickGlobals(dt, this.elapsed);

    const U = this.realm.U;
    U.uTime.value = this.elapsed;
    this._applyLight();
    U.uWindTravel.value += U.uWind.value.y * dt;
    G.uWindTravel.value = U.uWindTravel.value;
    this.eruption.update(dt);

    const a = this.dragon.animator, d = this.dragon.dragon;
    a.update(dt, this.camera);
    this.flight.update(dt, this.camera);

    // The breath tracks the jaws for as long as it lasts.
    if (this.fire.group.visible) {
      this.fire.origin.copy(d.mouth.position);
      if (d.mouthDir) this.fire.dir.copy(d.mouthDir).normalize();
    }
    this.fire.update(dt);
    const on = this.fire.group.visible ? this.fire.active : 0;
    U.uFire.value.set(this.fire.origin.x, this.fire.origin.y, this.fire.origin.z, on);
    U.uFireDir.value.copy(this.fire.dir);
    U.uFireLen.value = this.fire.reach;
    U.uFireCut.value = this.fire.cut;

    this.lightning.update(dt);
    const strike = this.strikeLight.position;
    U.uFlash.value.set(strike.x, strike.y, strike.z, this.lightning.flash);
    U.uFlashSpan.value.copy(this.lightning.flashSpan);
    const wave = G.uShockwave.value;
    const vent = this.realm.vent;
    const plume = U.uPlume.value;
    wave.set(vent.x, vent.y, vent.z, plume.w > 0.008 ? plume.z : -1);
    this._updateRoar(dt);

    this.village.update(dt, this.elapsed, U.uNight.value, this.eruption.surge);
    this.castle.update(dt, this.elapsed);
    this.props.update(dt, this.elapsed);
    this.forest.update(dt, this.camera);
    this.water.update(dt, this.camera);

    this.under.intensity = (18000 + 49000 * this.eruption.surge + 33000 * U.uBlast.value.y) * U.uLavaPower.value;

    U.uShadowBlob.value.set(a.pos.x, a.pos.y, a.pos.z, 46 * d.group.scale.x);

    this.director.update(dt);
    this.rig.update(dt, { dragon: a });
    this._syncEnvironment(dt);
    this._syncSunLight();
    this._positionSunShadow();
    const shadow = this.renderer.shadowMap;
    if (!shadow.autoUpdate && this.elapsed >= (this._nextWalkShadow ?? 0)) {
      shadow.needsUpdate = true;
      this._nextWalkShadow = this.elapsed + 1 / 22;
    }
    const surge = this.eruption.surge;
    this.air.setWeather({ ash: 0.09 + 0.62 * U.uAsh.value + surge, ember: 0.35 + surge, dust: 0.37 });
    this.air.update(dt, this.camera);
  }

  _syncEnvironment(dt) {
    const env = this.realm.updateEnvironment(dt);
    if (env && env !== this.scene.environment) {
      this.scene.environment = env;
      this.materials.setEnv(env);
      for (const mat of this.water.materials) mat.envMap = env;
    }
  }

  _syncSunLight() {
    const U = this.realm.U;
    const k = THREE.MathUtils.clamp(this.rig.focus.y / 2500, 0, 1);
    const moon = this.realm.keyDirection === U.uMoonDir.value;
    const sc = moon ? U.uMoonCol.value : U.uSunCol.value;
    const sh = moon ? sc : U.uSunColHigh.value;
    this.sun.color.setRGB(
      Math.max(1e-4, sc.x + (sh.x - sc.x) * k),
      Math.max(1e-4, sc.y + (sh.y - sc.y) * k),
      Math.max(1e-4, sc.z + (sh.z - sc.z) * k));
    this.sun.intensity = Math.PI;
    this.skyFill.intensity = THREE.MathUtils.lerp(0.54, 0.10, U.uNight.value) * (1 - 0.31 * U.uAsh.value);
    G.uSunColor.value.copy(this.sun.color);
    const airLight = (0.49 - 0.40 * U.uNight.value) * (1 - 0.46 * U.uAsh.value);
    G.uFogColor.value.setRGB(airLight * 0.88, airLight * 0.94, airLight);
  }

  _positionSunShadow() {
    // Move in whole shadow texels in the plane perpendicular to sunlight.
    // An orbit over a stationary facade then retains the same shadow samples.
    const dir = this.realm.keyDirection;
    const xAxis = this._shadowX.set(dir.z, 0, -dir.x).normalize();
    const yAxis = this._shadowY.crossVectors(dir, xAxis);
    const anchor = this.sun.target.position.copy(this.rig.focus);
    const cam = this.sun.shadow.camera;
    const texel = (cam.right - cam.left) / this.sun.shadow.mapSize.x;
    for (const axis of [xAxis, yAxis]) {
      const offset = anchor.dot(axis);
      anchor.addScaledVector(axis, Math.round(offset / texel) * texel - offset);
    }
    this.sun.position.copy(anchor).addScaledVector(dir, 1050);
  }

  _renderScene(dt, gradingDt = dt) {
    const delta = Math.max(gradingDt, 1e-4);
    this.post.update(delta, this._postCtx());
    this.sound.update(dt);
    this.perf.beginGpu();
    this.post.render(delta);
    this.perf.endGpu();
  }

  _updateRoar(dt) {
    const r = this._roar;
    const wave = G.uRoarWave.value;
    if (!r) { wave.w = -1; return; }
    r.t += dt;
    wave.set(r.origin.x, r.origin.y, r.origin.z, r.t * 300);
    if (wave.w > 900) { this._roar = null; wave.w = -1; }
  }

  /* ── commands (called by UI) ──────────────────────────────────────── */

  setCameraMode(mode) {
    if (mode === 'cinematic') this.director.start(this.director.index);
    else this.director.stop();
    this.rig.setMode(mode);
    const shadow = this.renderer.shadowMap;
    if (shadow.autoUpdate !== (mode !== 'walk')) {
      shadow.autoUpdate = mode !== 'walk';
      shadow.needsUpdate = true;
      this._nextWalkShadow = 0;
    }
    this._applyAtmosphereBudget();
  }

  action(kind) {
    const a = this.dragon.animator;
    switch (kind) {
      case 'fire': {
        if (a.state === 'perched') {
          const dir = a.forward.clone().setY(-0.28).normalize();
          const origin = this.dragon.dragon.mouth.position.clone();
          a.p.mouthOpen = 1; a.p.charge = 1;
          this.fire.ignite({ origin, dir, duration: 3.2, length: 175 });
          setTimeout(() => { a.p.mouthOpen = 0; a.p.charge = 0; }, 3600);
        } else {
          a.attack(this.target);
        }
        break;
      }
      case 'land': a.land(this.perch); break;
      case 'takeoff': a.takeoff(); break;
      case 'roar': a.roar(); break;
      case 'erupt': {
        if (this.eruption.trigger() && this.director.playing) this.director.showEruption();
        break;
      }
      case 'flyby': a.flyby(); break;
      case 'lightning': this.lightning.stormStrike(this.rig.focus, 450); break;
      case 'mute': {
        const m = this.sound.toggleMute();
        if (!m) this.sound.start();
        document.querySelectorAll('[data-act="mute"]').forEach((b) => {
          b.textContent = m ? 'Sound Off' : 'Sound On';
          b.classList.toggle('is-on', !m);
          b.setAttribute('aria-pressed', String(!m));
        });
        break;
      }
    }
  }

  _applyAtmosphereBudget() {
    const budget = RENDER[this.settings.tier] ?? RENDER.high;
    // Above native scale the extra pixels already add volume rays.
    const scale = Math.min(1, this.perf.scale);
    const walk = this.rig?.mode === 'walk';
    // The square contains little smoke. Keep the pixel grid for buildings
    // and terrain, and spend fewer ray samples on air at eye level.
    this.realm.setVolumeScale(budget.vol * (walk ? 0.82 : 1));
    this.realm.U.uVolSteps.value = Math.round(budget.steps * (walk ? 0.80 : 1) * (0.55 + scale * 0.45));
  }

  _applyRenderBudget() {
    this.renderer.setPixelRatio(this._pixelRatio());
    this._applyAtmosphereBudget();
    this.post.setSize(innerWidth, innerHeight);
  }

  setQuality(tier) {
    const S = this.settings.apply(tier);
    const R = RENDER[tier] ?? RENDER.high;
    this.realm.U.uQuality.value = R.quality;
    this.perf.reset();
    this.perf.flush();
    this._applyRenderBudget();
    bus.emit(EV.QUALITY, { tier, settings: S });
  }

  togglePause() {
    this.paused = !this.paused;
    gsap.globalTimeline.paused(this.paused);
    bus.emit(EV.PAUSE, { paused: this.paused });
  }

  _resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setPixelRatio(this._pixelRatio());
    this.renderer.setSize(w, h, false);
    this.rig.resize(w / h);
    this.post.setSize(w, h);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this.rig?.walk.dispose();
    for (const s of [this.perf, this.realm, this.fire, this.post, this.flight, this.lightning, this.eruption, this.sound,
      this.castle, this.village, this.ruins, this.props, this.forest, this.water, this.air]) s?.dispose?.();
    this.talus?.traverse(o => o.geometry?.dispose());
    this.renderer.dispose();
  }
}
