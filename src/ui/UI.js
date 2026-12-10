/**
 * HUD wiring.
 *
 * Pure DOM ↔ bus translation: no system reaches into the interface and the
 * interface never reaches into a system's internals — it calls commands on the
 * app and listens for events. Keyboard and pointer share the same command set.
 */
import { bus, EV } from '../core/EventBus.js';
import { MOOD_KEYS as WEATHER_KEYS } from '../core/App.js?v=real3';

export class UI {
  constructor(app) {
    this.app = app;
    this.hud = document.getElementById('hud');
    this.flash = document.getElementById('flash');
    this.dragonStateEl = document.getElementById('dragonState');
    this.regionEl = document.getElementById('regionName');
    this.todEl = document.getElementById('tod');
    this.todReadout = document.getElementById('todReadout');

    this._wireChips();
    this._wireKeys();
    this._wireBus();
  }

  /* ── chips ────────────────────────────────────────────────────────── */

  _group(selector, attr, fn) {
    const root = document.querySelector(selector);
    if (!root) return;
    root.addEventListener('click', (e) => {
      const btn = e.target.closest(`[data-${attr}]`);
      if (!btn) return;
      for (const b of root.querySelectorAll(`[data-${attr}]`)) b.classList.remove('is-on');
      btn.classList.add('is-on');
      fn(btn.dataset[attr], btn);
    });
  }

  _wireChips() {
    const app = this.app;

    this._group('#camChips', 'cam', (mode) => app.setCameraMode(mode));
    document.getElementById('wxChips')?.addEventListener('click', (event) => {
      const key = event.target.closest('[data-wx]')?.dataset.wx;
      if (key) app.setWeather(key);
    });
    document.getElementById('airChips')?.addEventListener('click', (event) => {
      const key = event.target.closest('[data-air]')?.dataset.air;
      if (key) app.setAir(key);
    });

    // Actions (not a radio group).
    document.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => app.action(btn.dataset.act));
    });

    // The render-FX and quality-tier chips were removed from the HUD (see the
    // note in index.html). App.setFx / App.setQuality still exist and still
    // work from the console; there is simply no UI bound to them, so there is
    // nothing to wire here.

    this.todEl?.addEventListener('input', () => {
      app.setTimeOfDay(this.todEl.valueAsNumber);
    });

    document.getElementById('pauseBtn')?.addEventListener('click', () => app.togglePause());
  }

  _writeClock(t) {
    const mins = Math.round(t * 1440);
    const h = String(Math.floor(mins / 60) % 24).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    const time = `${h}:${m}`;
    if (this.todReadout && this.todReadout.textContent !== time) this.todReadout.textContent = time;
    this.todEl?.setAttribute('aria-valuetext', time);
  }

  /* ── keyboard ─────────────────────────────────────────────────────── */

  _wireKeys() {
    const app = this.app;
    const modes = ['cinematic', 'orbit', 'follow', 'free', 'walk'];

    window.addEventListener('keydown', (e) => {
      // Don't steal keys while the walk controller has the pointer.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // The controls are wired before the first frame is ready.
      if (!app.started) return;
      // Free flight flies on E/Space (up) and Q (down); those must not also
      // trigger an eruption or pause the world.
      if (app.rig.mode === 'free' && (e.code === 'KeyE' || e.code === 'Space' || e.code === 'KeyQ')) {
        e.preventDefault();
        return;
      }
      switch (e.code) {
        case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4': case 'Digit5': {
          const i = Number(e.code.slice(-1)) - 1;
          app.setCameraMode(modes[i]);
          this._syncChip('#camChips', 'cam', modes[i]);
          break;
        }
        case 'KeyC': app.setCameraMode('cinematic'); this._syncChip('#camChips', 'cam', 'cinematic'); break;
        case 'KeyF': app.action('fire'); break;
        case 'KeyL': app.action('land'); break;
        case 'KeyT': app.action('takeoff'); break;
        case 'KeyR': app.action('roar'); break;
        case 'KeyE': app.action('erupt'); break;
        case 'KeyB': app.action('lightning'); break;
        case 'KeyM': app.action('mute'); break;
        case 'KeyX': {
          const i = (WEATHER_KEYS.indexOf(app.moodKey) + 1) % WEATHER_KEYS.length;
          app.setWeather(WEATHER_KEYS[i]);
          break;
        }
        case 'KeyN': app.setWeather('night'); break;
        case 'KeyH': this.hud.classList.toggle('is-hidden'); break;
        case 'KeyV':
          if (app.rig.mode === 'cinematic') app.director.next();
          break;
        case 'BracketLeft': app.nudgeTime(-0.5 / 24); break;
        case 'BracketRight': app.nudgeTime(0.5 / 24); break;
        case 'Space':
          if (app.rig.mode !== 'walk') { e.preventDefault(); app.togglePause(); }
          break;
      }
    });
  }

  _syncChip(root, attr, value) {
    const el = document.querySelector(root);
    if (!el) return;
    for (const b of el.querySelectorAll(`[data-${attr}]`)) {
      const selected = b.dataset[attr] === value;
      if (b.classList.contains('is-on') !== selected) b.classList.toggle('is-on', selected);
      if (attr !== 'cam' && b.getAttribute('aria-pressed') !== String(selected)) {
        b.setAttribute('aria-pressed', String(selected));
      }
    }
  }

  /* ── bus ──────────────────────────────────────────────────────────── */

  _wireBus() {
    const camHint = document.getElementById('camhint');
    const HINTS = {
      orbit: 'Drag to orbit · right-drag to pan · scroll to zoom · <kbd>double-click</kbd> anywhere to fly there',
      free: 'Drag to look · <kbd>WASD</kbd> fly · <kbd>E</kbd>/<kbd>Space</kbd> up · <kbd>Q</kbd> down · <kbd>Shift</kbd> fast · scroll = speed · <kbd>double-click</kbd> to fly there',
      cinematic: '<kbd>double-click</kbd> anywhere to explore it',
    };
    let hintTimer;
    bus.on(EV.CAMERA_MODE, ({ mode }) => {
      if (camHint) {
        clearTimeout(hintTimer);
        camHint.innerHTML = HINTS[mode] ?? '';
        camHint.hidden = !HINTS[mode];
        if (HINTS[mode]) hintTimer = setTimeout(() => { camHint.hidden = true; }, mode === 'cinematic' ? 6000 : 14000);
      }
      this._syncChip('#camChips', 'cam', mode);
      if (mode === 'walk' && this.regionEl) this.regionEl.textContent = 'Emberhold';
    });
    bus.on(EV.DRAGON_STATE, ({ state }) => {
      if (this.dragonStateEl) this.dragonStateEl.textContent = `State — ${state}`;
    });

    bus.on(EV.SHOT, ({ name }) => {
      if (this.regionEl) this.regionEl.textContent = name;
    });

    // EV.QUALITY no longer has anything to update — the tier readout and the
    // FX chips it used to sync are gone. PerfMonitor still emits it and still
    // scales the renderer; it just has no HUD to reflect into.

    let activeTimePreset;
    bus.on(EV.TIME_OF_DAY, ({ t, key }) => {
      if (this.todEl && this.todEl.valueAsNumber !== t) this.todEl.value = String(t);
      this._writeClock(t);
      if (activeTimePreset !== key) {
        this._syncChip('#wxChips', 'wx', key);
        activeTimePreset = key;
      }
    });
    bus.on(EV.WEATHER, ({ key }) => this._syncChip('#airChips', 'air', key));

    bus.on(EV.PAUSE, ({ paused }) => {
      const b = document.getElementById('pauseBtn');
      if (b) b.textContent = paused ? '▶ Resume' : '⏸ Pause';
    });

    // Screen flash (eruption, lightning, fire ignition).
    bus.on(EV.FLASH, ({ intensity = 0.4, duration = 0.4, color = '#fff' }) => {
      if (!this.flash) return;
      this.flash.style.background = color;
      this.flash.style.transition = 'none';
      this.flash.style.opacity = String(intensity);
      requestAnimationFrame(() => {
        this.flash.style.transition = `opacity ${duration}s cubic-bezier(.2,0,.4,1)`;
        this.flash.style.opacity = '0';
      });
    });
  }
}
