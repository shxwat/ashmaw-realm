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
import { PerfMonitor } from './PerfMonitor.js';
import { buildTextures, loadScannedRock } from '../materials/ProceduralTextures.js';
import { MaterialLibrary } from '../materials/MaterialLibrary.js';
import { G, tickGlobals } from '../materials/GlobalUniforms.js';
import { Realm } from '../render/Realm.js';
import { Dragon } from '../dragon/Dragon.js';
import { DragonAnimator } from '../dragon/DragonAnimator.js';
import { Flight } from '../dragon/Flight.js';
import { FireBreath } from '../dragon/FireBreath.js';
import { PostFX } from '../effects/PostFX.js';
import { CameraRig } from '../camera/CameraRig.js';
import { CinematicDirector } from '../camera/CinematicDirector.js';
import { Lightning } from '../events/Lightning.js';
import { Eruption } from '../events/Eruption.js';
import { SoundEngine } from '../audio/SoundEngine.js';
import { UI } from '../ui/UI.js';
import { Castle } from '../structures/Castle.js';
import { Village } from '../structures/Village.js';
import { Ruins } from '../structures/Ruins.js';
import { Props } from '../structures/Props.js';
import { Forest } from '../world/Vegetation.js';
import { Rocks } from '../world/Rocks.js';
import { makeRng } from '../utils/Noise.js';
import { Water } from '../world/Water.js';
import { Atmosphere } from '../particles/Atmosphere.js';

const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const go = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(go);
  // A backgrounded tab throttles rAF; a MessageChannel tick keeps the build moving.
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { if (document.hidden) go(); };
  ch.port2.postMessage(0);
});

/** Internal render height and marching budgets per tier. */
const RENDER = {
  low:    { lines: 600,  world: 1.00, vol: 0.40, steps: 44, quality: 0.2 },
  medium: { lines: 760,  world: 1.00, vol: 0.50, steps: 56, quality: 0.5 },
  high:   { lines: 940,  world: 1.00, vol: 0.50, steps: 72, quality: 1.0 },
  ultra:  { lines: 1200, world: 1.00, vol: 0.60, steps: 88, quality: 1.0 },
};

/**
 * Light. One sun on an arc and a handful of numbers; the sky, the ambient,
 * the fog colour and the reflections all follow from where the sun is.
 */
export const MOODS = {
  golden: { label: 'Golden Hour', el: 0.29,  az: 2.55, exposure: 0.78, fog: 0.00008, haze: 0.40 },
  dusk:   { label: 'Dusk',        el: 0.045, az: 2.60, exposure: 1.00, fog: 0.00010, haze: 0.50 },
  blue:   { label: 'Blue Hour',   el: -0.075, az: 2.66, exposure: 1.75, fog: 0.00010, haze: 0.55 },
  night:  { label: 'Night',       el: -0.30, az: 2.80, exposure: 2.60, fog: 0.00007, haze: 0.45 },
  ashfall:{ label: 'Ashfall',     el: 0.07,  az: 2.60, exposure: 1.15, fog: 0.00034, haze: 1.60 },
};
export const MOOD_KEYS = Object.keys(MOODS);

export class App {
  constructor({ canvas, context, onProgress }) {
    this.canvas = canvas;
    this.context = context;
    this.onProgress = onProgress ?? (() => {});
    this.settings = new Settings(detectTier(context));
    this.paused = false;
    this.clock = new THREE.Clock();
    this.elapsed = 0;
    this._raf = 0;
    this.light = { ...MOODS.golden };
    this.moodKey = 'golden';
  }

  /* ── build ────────────────────────────────────────────────────────── */

  _pixelRatio() {
    const r = RENDER[this.settings.tier] ?? RENDER.high;
    return Math.min(devicePixelRatio || 1, r.lines / Math.max(innerHeight, 1));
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
        canvas: this.canvas, context: this.context, antialias: false, powerPreference: 'high-performance',
        stencil: false, depth: true, alpha: false,
      });
      this.renderer.setPixelRatio(this._pixelRatio());
      this.renderer.setSize(innerWidth, innerHeight, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 0.62;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.info.autoReset = false;

      this.scene = new THREE.Scene();
      this.perf = new PerfMonitor(this.renderer);
      this.perf.onScale = (s) => {
        const budget = RENDER[this.settings.tier] ?? RENDER.high;
        // Keep opaque geometry at a stable pixel grid as the load changes.
        this.realm?.setVolumeScale(budget.vol * Math.sqrt(s));
        if (this.realm) this.realm.U.uVolSteps.value = Math.round(budget.steps * (0.55 + s * 0.45));
      };
    });

    await step(0.16, 'Raising the mountain', async () => {
      this.realm = new Realm(this.renderer, { worldScale: R.world, volScale: R.vol, quality: R.quality });
      this.realm.U.uVolSteps.value = R.steps;
      await this.realm.build({
        yieldFn: nextFrame,
        onProgress: (k) => this.onProgress(0.16 + k * 0.5, 'Raising the mountain'),
      });
      this._applyLight(true);
    });

    await step(0.70, 'Weaving hide and scale', async () => {
      this.textures = buildTextures();
      await loadScannedRock(this.textures);
      this.realm.setSurfaceTextures(this.textures.rock);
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

      // The glow from below: lava and the vent, as a soft upward light.
      this.under = new THREE.DirectionalLight(0xff5a1a, 0);
      this.scene.add(this.under, this.under.target);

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
      this.fire = new FireBreath(this.materials, S);
      // The breath itself is rendered volumetrically by the realm; keep the
      // particle system for its sparks, lights and gameplay, hide its sprites.
      for (const m of [this.fire.jet, this.fire.smoke, this.fire.impact.mesh]) m.visible = false;
      this.fire.jet.layers.set(31); this.fire.smoke.layers.set(31); this.fire.impact.mesh.layers.set(31);
      this.scene.add(this.fire.group);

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
      this.eruption = new Eruption({ realm: this.realm, lightning: this.lightning });


    });

    await step(0.94, 'Mounting the lens', () => {
      this.rig = new CameraRig(this.canvas, { aspect: innerWidth / innerHeight });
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
      bus.emit(EV.TIME_OF_DAY, { t: App.elToSlider(this.light.el) });
      bus.emit(EV.QUALITY, { tier: S.tier, settings: S });

      addEventListener('resize', () => this._resize(), { passive: true });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.clock.getDelta();
      });
    });

    await step(0.97, 'Compiling shaders', async () => {
      this.dragon.animator.update(0.016, this.camera);
      await this.renderer.compileAsync(this.scene, this.camera);
      // One real frame so every realm program links before the curtain lifts.
      this.post.update(0.016, this._postCtx());
      this.post.render(0.016);
    });

    return this;
  }

  /* ── light ────────────────────────────────────────────────────────── */

  _applyLight(force = false) {
    const L = this.light;
    const ce = Math.cos(L.el);
    this.realm.setSun(new THREE.Vector3(Math.cos(L.az) * ce, Math.sin(L.el), Math.sin(L.az) * ce));
    this.realm.U.uFog.value.x = L.fog;
    this.realm.U.uHaze.value = L.haze;
    G.uSunDir.value.copy(this.realm.sunDir);
    if (force) this.realm._skyDirty = true;
  }

  setWeather(key) {
    const m = MOODS[key];
    if (!m) return;
    this.moodKey = key;
    gsap.killTweensOf(this.light);
    gsap.to(this.light, {
      el: m.el, az: m.az, exposure: m.exposure, fog: m.fog, haze: m.haze,
      duration: 4.5, ease: 'sine.inOut',
    });
    bus.emit(EV.WEATHER, { key });
    bus.emit(EV.TIME_OF_DAY, { t: App.elToSlider(m.el) });
  }

  /** Slider 0..1 runs the sun from high afternoon down through dusk into night. */
  static sliderToEl(v) { return 0.62 - Math.pow(v, 0.8) * 0.98; }
  static elToSlider(el) { return Math.pow(Math.min(1, Math.max(0, (0.62 - el) / 0.98)), 1.25); }

  setTimeOfDay(v) {
    gsap.killTweensOf(this.light);
    const el = App.sliderToEl(v);
    this.light.el = el;
    // Exposure follows the light the way an eye (or a camera on auto) would.
    this.light.exposure = el > 0.045
      ? THREE.MathUtils.lerp(1.0, 0.62, Math.min(1, (el - 0.045) / 0.5))
      : THREE.MathUtils.lerp(1.0, 2.6, Math.min(1, (0.045 - el) / 0.34));
  }

  nudgeTime(d) {
    const v = Math.min(1, Math.max(0, App.elToSlider(this.light.el) + d * 2));
    this.setTimeOfDay(v);
    bus.emit(EV.TIME_OF_DAY, { t: v });
  }

  /* ── loop ─────────────────────────────────────────────────────────── */

  start() {
    this.started = true;
    this.clock.start();
    this.director.start(0);
    const loop = () => {
      this._raf = requestAnimationFrame(loop);
      this._frame();
    };
    loop();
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
        bloom: 0.20 + 0.10 * this.eruption.surge + 0.10 * U.uNight.value,
        bloomRadius: 0.72, bloomThreshold: 1.25,
        godRays: 0.42,
        lift: 0x05060a, shadowTint: 0x2b3a5c, highlightTint: 0xfff2dc,
      },
    };
  }

  _frame() {
    this.renderer.info.reset();
    const raw = this.clock.getDelta();
    const dt = this.paused ? 0 : Math.min(raw, 1 / 20);
    this.elapsed += dt;
    tickGlobals(dt, this.elapsed);

    const U = this.realm.U;
    if (dt > 0) {
      U.uTime.value = this.elapsed;
      this._applyLight();
      this.eruption.update(dt);

      const a = this.dragon.animator, d = this.dragon.dragon;
      a.update(dt, this.camera);
      this.flight.update(dt, this.camera);

      // The breath tracks the jaws for as long as it lasts.
      if (this.fire.group.visible) {
        this.fire.origin.copy(d.mouth.position);
        if (d.mouthDir) this.fire.dir.copy(d.mouthDir).normalize();
      }
      this.fire.update(dt, this.camera);
      const on = this.fire.group.visible ? this.fire.active : 0;
      U.uFire.value.set(this.fire.origin.x, this.fire.origin.y, this.fire.origin.z, on);
      U.uFireDir.value.copy(this.fire.dir);
      U.uFireLen.value = this.fire.reach;

      this.lightning.update(dt);
      const strike = this.strikeLight.position;
      U.uFlash.value.set(strike.x, strike.y, strike.z, this.lightning.flash);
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

      // ── mesh lighting follows the sky ──────────────────────────────
      const sc = U.uSunCol.value;
      const sh = U.uSunColHigh.value;
      const k = THREE.MathUtils.clamp(this.rig.focus.y / 2500, 0, 1);
      this.sun.color.setRGB(
        Math.max(1e-4, sc.x + (sh.x - sc.x) * k),
        Math.max(1e-4, sc.y + (sh.y - sc.y) * k),
        Math.max(1e-4, sc.z + (sh.z - sc.z) * k));
      this.sun.intensity = Math.PI;
      this.skyFill.intensity = THREE.MathUtils.lerp(0.28, 0.045, U.uNight.value);
      G.uSunColor.value.copy(this.sun.color);

      const toVent = this.realm.vent.clone().sub(a.pos);
      const dv = toVent.length();
      const glow = (0.35 + 2.4 * this.eruption.surge) * 260000 / (dv * dv + 90000)
                 + 0.25 * Math.exp(-Math.max(a.pos.y - 40, 0) / 220);
      this.under.intensity = glow * U.uLavaPower.value;
      this.under.target.position.copy(a.pos);
      this.under.position.copy(a.pos).addScaledVector(toVent.normalize(), 300).add(new THREE.Vector3(0, -260, 0));

      U.uShadowBlob.value.set(a.pos.x, a.pos.y, a.pos.z, 46 * d.group.scale.x);

      const env = this.realm.updateEnvironment(dt);
      if (env && env !== this.scene.environment) {
        this.scene.environment = env;
        this.materials.setEnv(env);
        for (const mat of this.water.materials) mat.envMap = env;
      }

      this.director.update(dt);
      this.rig.update(dt, { dragon: a });
      // Move in whole shadow texels in the plane perpendicular to sunlight.
      // An orbit over a stationary facade then retains the same shadow samples.
      const dir = this.realm.sunDir;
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
      const surge = this.eruption.surge;
      this.air.setWeather({ ash: 0.12 + 0.6 * U.uHaze.value + surge, ember: 0.35 + surge, dust: 0.37 });
      this.air.update(dt, this.camera);
    }

    this.post.update(Math.max(dt, 1e-4), this._postCtx());
    this.sound.update(dt);
    this.post.render(Math.max(dt, 1e-4));
    if (!this.paused) this.perf.update(Math.max(raw, 1e-4));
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
    this.rig.setMode(mode === 'cinematic' ? 'cinematic' : mode);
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
      case 'erupt': this.eruption.trigger(); break;
      case 'flyby': a.flyby(); break;
      case 'lightning': this.lightning.stormStrike(this.rig.focus, 450); break;
      case 'mute': {
        const m = this.sound.toggleMute();
        document.querySelectorAll('[data-act="mute"]').forEach((b) => {
          b.textContent = m ? 'Sound Off' : 'Sound On';
          b.classList.toggle('is-on', !m);
        });
        break;
      }
    }
  }

  setQuality(tier) {
    const S = this.settings.apply(tier);
    const R = RENDER[tier] ?? RENDER.high;
    this.realm.U.uQuality.value = R.quality;
    this.realm.U.uVolSteps.value = R.steps;
    this.realm.worldScale = R.world; this.realm.volScale = R.vol;
    this.perf.scale = 1;
    this.renderer.setPixelRatio(this._pixelRatio());
    this.post.setSize(innerWidth, innerHeight);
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
    for (const s of [this.realm, this.fire, this.post, this.flight, this.lightning, this.sound,
      this.castle, this.village, this.ruins, this.props, this.forest, this.water, this.air]) s?.dispose?.();
    this.talus?.traverse(o => o.geometry?.dispose());
    this.renderer.dispose();
  }
}
