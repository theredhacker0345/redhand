import { Rng } from "./rng.js";

/**
 * Session persona: one consistent human profile per operating session.
 * A fresh random delay for every action is statistically uniform — a real
 * person has a stable typing tempo, dwell range and cursor flamboyance that
 * persist across a session. Persona samples those traits ONCE (seeded) and
 * the driver consults them on every action.
 */

export interface PersonaOptions {
  /** Seeded RNG for deterministic tests. */
  rng?: Rng;
}

export class Persona {
  /** Typing tempo multiplier — cadence delays scale by this (0.75..1.35). */
  readonly delayScale: number;
  /** Dwell multiplier — pre-click pause scales by this (0.8..1.3). */
  readonly dwellBias: number;
  /** Overshoot bias — 0 = never overshoots, 1 = baseline chances. */
  readonly flamboyance: number;
  /** Wheel tempo multiplier — scroll delays scale by this (0.7..1.4). */
  readonly wheelTempo: number;

  constructor(options: PersonaOptions = {}) {
    const rng = options.rng ?? new Rng();
    this.delayScale = rng.normal(1, 0.12);
    this.dwellBias = rng.normal(1, 0.1);
    this.flamboyance = rng.normal(1, 0.25);
    this.wheelTempo = rng.normal(1, 0.14);
  }
}
