/**
 * The eruption.
 *
 * At rest the mountain fumes: a thin column, a dull throat. Triggered, it runs
 * a paroxysm in four movements — a tremor, the blast and its pressure front,
 * a rising ash column and collapse down the flanks, then a long decay.
 */
import { gsap } from 'gsap';
import { bus, EV } from '../core/EventBus.js';
import { Ejecta } from './Ejecta.js';

const REST = { erupt: 0.14, height: 680, density: 0.36, lava: 1.0, jet: 0 };

export class Eruption {
  constructor({ realm, lightning, quality }) {
    this.realm = realm;
    this.lightning = lightning;
    this.s = { ...REST, shockR: 0, shockK: 0 };
    this.active = false;
    this.lavaTravel = 0;
    this.plumeTravel = 0;
    this.lavaFront = -1;
    this.blastAge = -1;
    this.ashFront = 0;
    this.ejecta = new Ejecta(realm, quality);
    this._tl = null;
    this._apply();
  }

  /** 0 at rest … 1 at full paroxysm. Drives rumble, exposure and the under-glow. */
  get surge() { return Math.max(0, (this.s.erupt - REST.erupt) / (1 - REST.erupt)); }
  get disturbance() { return this.surge; }

  trigger() {
    if (this.active) return false;
    this.active = true;
    const s = this.s, vent = this.realm.vent;
    const tl = gsap.timeline({ onComplete: () => { this.active = false; } });

    tl.call(() => bus.emit(EV.SHAKE, { amplitude: 0.46, duration: 1.3, frequency: 8 }));
    tl.to(s, { erupt: 0.29, lava: 1.26, duration: 1.25, ease: 'power2.in' });
    tl.addLabel('blast');

    tl.call(() => {
      this.lavaFront = 0;
      this.blastAge = 0;
      this.ashFront = 0;
      this.ejecta.emit(1);
      bus.emit(EV.ERUPTION, { stage: 'blast', pos: vent.clone() });
      bus.emit(EV.SHAKE, { amplitude: 2.25, duration: 2.6, frequency: 17 });
    }, null, 'blast');
    tl.to(s, { erupt: 1, density: 1.12, lava: 1.82, duration: 1.15, ease: 'power3.out' }, 'blast');
    tl.fromTo(s, { shockR: 30, shockK: 0.82 },
      { shockR: 2570, shockK: 0, duration: 7.4, ease: 'none', immediateRender: false }, 'blast');
    tl.to(s, { height: 1340, duration: 9.5, ease: 'power1.out' }, 'blast');
    tl.to(s, { height: 1930, duration: 17, ease: 'sine.out' }, 'blast+=9.5');
    tl.call(() => this.lightning?.setVolcanic(1.27, vent), null, 'blast+=2');
    tl.call(() => bus.emit(EV.SHAKE, { amplitude: 0.55, duration: 6, frequency: 10 }), null, 'blast+=2.2');

    for (const [delay, power] of [[0, 1], [1.85, 0.62], [4.7, 0.77], [8.2, 0.54], [13.4, 0.33]]) {
      const at = `blast+=${delay}`;
      if (delay) tl.call(() => this.ejecta.emit(power), null, at);
      tl.to(s, { jet: power, duration: 0.22, ease: 'power2.out' }, at);
      tl.to(s, { jet: 0.09, duration: 1.25, ease: 'power2.out' }, `blast+=${delay + 0.22}`);
    }

    tl.to(s, { erupt: 0.48, lava: 1.34, density: 0.73, duration: 13, ease: 'sine.inOut' }, 'blast+=15');
    tl.call(() => this.lightning?.setVolcanic(0.45), null, 'blast+=21');
    tl.to(s, { erupt: REST.erupt, density: REST.density, lava: REST.lava, height: REST.height,
      jet: 0, duration: 24, ease: 'sine.inOut' }, 'blast+=28');
    tl.call(() => {
      this.lavaFront = -1;
      this.blastAge = -1;
      this.lightning?.setVolcanic(0);
      bus.emit(EV.ERUPTION, { stage: 'end' });
    });
    this._tl = tl;
    return true;
  }

  _apply() {
    const U = this.realm.U, s = this.s;
    U.uErupt.value = s.erupt;
    U.uLavaPower.value = s.lava;
    U.uLavaTravel.value = this.lavaTravel;
    U.uPlumeTravel.value = this.plumeTravel;
    U.uLavaFront.value = this.lavaFront;
    U.uPlume.value.set(s.density, s.height, s.shockR, s.shockK);
    const age = this.blastAge;
    const ash = age > 3.1 ? Math.min(1, (age - 3.1) / 3.6) * Math.exp(-Math.max(age - 13, 0) / 8.5) : 0;
    U.uBlast.value.set(age, s.jet, this.ashFront, ash);
  }

  update(dt) {
    this.plumeTravel += (6 + this.surge * 61 + this.s.jet * 48) * dt;
    this.lavaTravel += (2.1 + this.surge * 15.0) * dt;
    if (this.lavaFront >= 0) this.lavaFront += (11.0 + this.surge * 31.0) * dt;
    if (this.blastAge >= 0) {
      this.blastAge += dt;
      if (this.blastAge > 3.1) this.ashFront = Math.min(660, this.ashFront + 52 * dt);
    }
    this.ejecta.update(dt);
    this._apply();
  }

  dispose() {
    this._tl?.kill();
    this.ejecta.dispose();
  }
}
