import { Rng } from "./rng.js";

/**
 * Humanized scrolling: a wheel plan of variable-delta dispatches with pauses —
 * never a single machine-perfect jump. Real wheels produce a first big flick,
 * a burst of notches, occasional direction-settling stutter and a tail-off;
 * the plan models that shape from a seeded RNG.
 */

export interface WheelStep {
  /** Signed pixel delta for Input.dispatchMouseEvent (mouseWheel). */
  deltaY: number;
  /** Milliseconds to wait BEFORE dispatching this step. */
  delayMs: number;
}

export interface WheelOptions {
  /** Seeded RNG for deterministic tests. */
  rng?: Rng;
  /** Positive direction multiplier: 1 = down, -1 = up. */
  direction?: 1 | -1;
}

/**
 * Build the dispatch plan for scrolling `notches` wheel notches (~120px each).
 * @returns ordered steps — honor each delay, dispatch each deltaY.
 */
export function wheelPlan(notches: number, options: WheelOptions = {}): WheelStep[] {
  const rng = options.rng ?? new Rng();
  const direction = options.direction ?? 1;
  const steps: WheelStep[] = [];
  let remaining = Math.max(0, Math.round(notches));
  /* Humans commit to a direction with one decisive flick, then either
     chain notches in bursts or keep rolling — modeled as: flick step,
     then per-notch bursts of 1-3 with a chance of a mid-scroll pause. */
  if (remaining > 0 && rng.chance(0.55)) {
    const flick = Math.min(remaining, rng.int(2, 3));
    steps.push({ deltaY: direction * flick * wheelDelta(rng), delayMs: rng.int(20, 60) });
    remaining -= flick;
  }
  while (remaining > 0) {
    const burst = Math.min(remaining, rng.int(1, 3));
    steps.push({ deltaY: direction * burst * wheelDelta(rng), delayMs: rng.int(24, 70) });
    remaining -= burst;
    if (remaining > 0 && rng.chance(0.18)) {
      steps.push({ deltaY: 0, delayMs: rng.int(90, 240) });
    }
  }
  /* A settle beat: one small counter-nudge or a final pause, as fingers do. */
  if (steps.length > 0 && rng.chance(0.3)) {
    steps.push({ deltaY: direction * rng.int(20, 60), delayMs: rng.int(60, 140) });
  }
  return steps.length > 0 ? steps : [{ deltaY: direction * 120, delayMs: 30 }];
}

/** Per-notch pixel delta — 120px nominal, jittered like a real wheel. */
function wheelDelta(rng: Rng): number {
  return Math.round(120 * rng.normal(1, 0.06));
}
