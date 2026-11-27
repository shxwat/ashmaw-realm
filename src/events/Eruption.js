/**
 * The eruption.
 *
 * At rest the mountain fumes: a thin column, a dull throat. Triggered, it runs
 * a paroxysm in four movements — a tremor, the blast and its pressure front,
 * a sustained column that climbs to three kilometres and fills with lightning,
 * and a long decay back to fuming.
 *
 * It owns no geometry. It drives a handful of uniforms on the realm renderer
 * and emits events; the camera shake, the screen flash and the sound all hang
 * off those.
 */
import { gsap } from 'gsap';
import { bus, EV } from '../core/EventBus.js';

const REST = { erupt: 0.14, height: 1500, density: 0.55, lava: 1.0 };

export class Eruption {
  constructor({ realm, lightning }) {
    this.realm = realm;
    this.lightning = lightning;
    this.s = { ...REST, shockR: 0, shockK: 0 };
    this.active = false;
    this.lavaTravel = 0;
    this.plumeTravel = 0;
    this.lavaFront = -1;
    this._tl = null;
    this._apply();
  }

  /** 0 at rest … 1 at full paroxysm. Drives rumble, exposure and the under-glow. */
  get surge() { return Math.max(0, (this.s.erupt - REST.erupt) / (1 - REST.erupt)); }
  get disturbance() { return this.surge; }

  trigger() {
    if (this.active) return;
    this.active = true;
    const s = this.s, vent = this.realm.vent;
    const tl = gsap.timeline({ onComplete: () => { this.active = false; } });

    // 1. Tremor.
    tl.call(() => bus.emit(EV.SHAKE, { amplitude: 0.5, duration: 1.6, frequency: 7 }));
    tl.to(s, { erupt: 0.3, lava: 1.25, duration: 1.5, ease: 'power2.in' });

    // 2. Blast.
    tl.call(() => {
      this.lavaFront = 0;
      bus.emit(EV.ERUPTION, { stage: 'blast', pos: vent.clone() });
      bus.emit(EV.SHAKE, { amplitude: 2.4, duration: 7.5, frequency: 22 });
      this.lightning?.setVolcanic(1.5, vent.clone().setY(vent.y + 260));
    });
    tl.to(s, { erupt: 1, density: 0.95, lava: 1.7, duration: 1.1, ease: 'power3.out' }, '>');
    tl.fromTo(s, { shockR: 40, shockK: 1 },
      { shockR: 4200, shockK: 0, duration: 11, ease: 'none' }, '<');

    // 3. The column climbs.
    tl.to(s, { height: 3100, duration: 15, ease: 'power2.out' }, '<');
    tl.call(() => bus.emit(EV.SHAKE, { amplitude: 0.7, duration: 9, frequency: 12 }), null, '<4');

    // 4. Decay.
    tl.to(s, { erupt: 0.5, lava: 1.3, duration: 12, ease: 'sine.inOut' }, '>4');
    tl.call(() => this.lightning?.setVolcanic(0.5));
    tl.to(s, { erupt: REST.erupt, density: REST.density, lava: REST.lava, height: REST.height,
      duration: 22, ease: 'sine.inOut' });
    tl.call(() => {
      this.lavaFront = -1;
      this.lightning?.setVolcanic(0);
      bus.emit(EV.ERUPTION, { stage: 'end' });
    });
    this._tl = tl;
  }

  _apply() {
    const U = this.realm.U, s = this.s;
    U.uErupt.value = s.erupt;
    U.uLavaPower.value = s.lava;
    U.uLavaTravel.value = this.lavaTravel;
    U.uPlumeTravel.value = this.plumeTravel;
    U.uLavaFront.value = this.lavaFront;
    U.uPlume.value.set(s.density, s.height, s.shockR, s.shockK);
  }

  update(dt) {
    this.plumeTravel += (7.0 + this.s.erupt * 22.0) * dt;
    this.lavaTravel += (2.1 + this.surge * 15.0) * dt;
    if (this.lavaFront >= 0) this.lavaFront += (11.0 + this.surge * 31.0) * dt;
    this._apply();
  }
}
