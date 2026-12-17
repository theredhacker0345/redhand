import { describe, expect, it } from "vitest";
import { Rng } from "./rng.js";
import { Persona } from "./persona.js";
import { wheelPlan } from "./wheel.js";

describe("wheelPlan", () => {
  it("covers the requested distance in signed deltas", () => {
    const plan = wheelPlan(6, { rng: new Rng(42), direction: 1 });
    const total = plan.reduce((sum, s) => sum + s.deltaY, 0);
    expect(total).toBeGreaterThanOrEqual(6 * 100);
    expect(total).toBeLessThanOrEqual(6 * 145);
    expect(plan.every((s) => s.deltaY >= 0)).toBe(true);
  });

  it("never exceeds the requested distance in magnitude", () => {
    const plan = wheelPlan(2, { rng: new Rng(7), direction: -1 });
    const total = Math.abs(plan.reduce((sum, s) => sum + s.deltaY, 0));
    expect(total).toBeLessThanOrEqual(2 * 145);
    expect(plan.every((s) => s.deltaY <= 0)).toBe(true);
  });

  it("produces multiple steps with positive delays (not one machine jump)", () => {
    const plan = wheelPlan(10, { rng: new Rng(1) });
    expect(plan.length).toBeGreaterThan(2);
    expect(plan.every((s) => s.delayMs >= 0)).toBe(true);
    /* zero-delta pause steps are allowed; at least one real delta exists */
    expect(plan.some((s) => s.deltaY !== 0)).toBe(true);
  });

  it("handles zero and negative notches with a single safe step", () => {
    expect(wheelPlan(0, { rng: new Rng(3) })).toHaveLength(1);
    expect(wheelPlan(-5, { rng: new Rng(3) })).toHaveLength(1);
  });

  it("is deterministic for a fixed seed", () => {
    expect(wheelPlan(5, { rng: new Rng(9) })).toEqual(wheelPlan(5, { rng: new Rng(9) }));
  });
});

describe("Persona", () => {
  it("keeps one consistent profile per session", () => {
    const persona = new Persona({ rng: new Rng(11) });
    expect(persona.delayScale).toBe(persona.delayScale);
    expect(persona.dwellBias).toBe(persona.dwellBias);
  });

  it("stays in plausible human bounds across seeds", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const persona = new Persona({ rng: new Rng(seed * 7919) });
      expect(persona.delayScale).toBeGreaterThan(0.5);
      expect(persona.delayScale).toBeLessThan(1.5);
      expect(persona.dwellBias).toBeGreaterThan(0.5);
      expect(persona.dwellBias).toBeLessThan(1.5);
      expect(persona.flamboyance).toBeGreaterThan(0);
      expect(persona.wheelTempo).toBeGreaterThan(0.4);
      expect(persona.wheelTempo).toBeLessThan(1.6);
    }
  });

  it("varies between seeds (not one global constant)", () => {
    const a = new Persona({ rng: new Rng(1) });
    const b = new Persona({ rng: new Rng(2) });
    expect(a.delayScale).not.toBe(b.delayScale);
  });
});
