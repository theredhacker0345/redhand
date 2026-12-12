import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserHandle, FixtureServer } from "./harness.js";
import { launchBrowser, probeLoopback, serveFixtures } from "./harness.js";

/**
 * Real-CDP integration harness — tagged `@integration`, runs only with
 * RUN_INTEGRATION=1 (unit gates stay hermetic; see docs/test-plan.md).
 *
 * Everything here drives the production attach path: a headless Chromium is
 * launched with --remote-debugging-port and BrowserSession.connect({ port })
 * attaches over raw CDP — the same wiring `redhand attach` uses in the field.
 */
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const run = process.env["RUN_INTEGRATION"] === "1";
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
const d = run ? describe : describe.skip; // @integration — real browser required

let browser: BrowserHandle | null = null;
let fixtures: FixtureServer | null = null;
let crossFixtures: FixtureServer | null = null;

d("e2e: real CDP attach (headless Chromium)", () => {
  beforeAll(async () => {
    browser = await launchBrowser();
    // Which loopback form does THIS browser accept? (some Windows builds
    // reject IPv4 literals — see probeLoopback)
    const hostForm = await probeLoopback(browser.session);
    crossFixtures = await serveFixtures(hostForm); // second origin for the cross-origin frame
    fixtures = await serveFixtures(hostForm, crossFixtures?.origin);
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    await fixtures?.close();
    await crossFixtures?.close();
  });

  it("attaches through BrowserSession.connect({ port }) and snapshots a plain page", async () => {
    const session = browser?.session;
    expect(session).toBeDefined();
    await session?.navigate(fixtures!.url("/shadow.html"));
    const snap = await session!.snapshot();
    expect(snap.elements.length).toBeGreaterThan(0);
    expect(snap.rendered).toContain("Plain button");
  });

  it("snapshots a require-trusted-types-for page without crashing (Trusted Types fix)", async () => {
    const session = browser?.session;
    await session?.navigate(fixtures!.url("/tt/trusted-types.html"));
    const snap = await session!.snapshot();
    expect(snap.elements.length).toBeGreaterThan(0);
    const banner = (await session!.evaluate(
      "document.getElementById('redhand-overlay-banner') !== null",
    )) as boolean;
    expect(banner).toBe(true);
    const note = (await session!.evaluate("document.getElementById('tt-note') ? document.getElementById('tt-note').textContent : null")) as string | null;
    expect(note).toBe("TT note present");
  });

  it("pierces open + closed + nested shadow roots and marks container origin", async () => {
    const session = browser?.session;
    await session?.navigate(fixtures!.url("/shadow.html"));
    const snap = await session!.snapshot();
    const texts = snap.elements.map((e) => e.text ?? "");
    expect(texts).toContain("Open shadow button");
    expect(texts).toContain("Closed shadow button");
    expect(texts).toContain("Deep nested button");
    expect(texts).toContain("Slotted action");
    const shadowEls = snap.elements.filter((e) => e.inShadow === true);
    expect(shadowEls.length).toBeGreaterThanOrEqual(4);
    expect(snap.piercing.shadowRoots).toBeGreaterThanOrEqual(4);
    expect(snap.piercing.closedShadowRoots).toBeGreaterThanOrEqual(1);
    // closed-root content is clickable through the composed index
    const closedBtn = snap.elements.find((e) => e.text === "Closed shadow button");
    expect(closedBtn?.rect.width).toBeGreaterThan(0);
  });

  it("descends into same-origin iframes and skips cross-origin ones with a typed note", async () => {
    const session = browser?.session;
    await session?.navigate(fixtures!.url("/frames.html"));
    // give the iframes a beat to load
    await new Promise((r) => setTimeout(r, 500));
    const snap = await session!.snapshot();
    const framed = snap.elements.find((e) => e.text === "Framed action");
    expect(framed).toBeDefined();
    expect(framed?.inFrame).toBe(true);
    expect(snap.piercing.sameOriginFrames).toBe(1);
    expect(snap.piercing.crossOriginFramesSkipped).toBe(1);
    // composed rect = iframe position + element position inside the frame
    const rect = await session!.evaluate(
      `__redhand.liveRect(${framed!.index}).rect`,
    ) as { x: number; y: number };
    const iframeLeft = (await session!.evaluate(
      "document.getElementById('same').getBoundingClientRect().left",
    )) as number;
    expect(rect.x).toBeGreaterThan(iframeLeft);
  });

  it("raises a typed NOT_ATTACHED for stale indices after navigation", async () => {
    const session = browser?.session;
    await session?.navigate(fixtures!.url("/shadow.html"));
    const snap = await session!.snapshot();
    const staleIndex = snap.elements[0]!.index;
    await session?.navigate(fixtures!.url("/tables.html"));
    await expect(session!.click(staleIndex, "fast")).rejects.toMatchObject({ code: "NOT_ATTACHED" });
  });

  it("keeps snapshot latency honest on the benchmark fixture", async () => {
    const session = browser?.session;
    await session?.navigate(fixtures!.url("/bench.html"));
    await session!.snapshot(); // warm-up (executor install, first paint)
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = Date.now();
      await session!.snapshot();
      samples.push(Date.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length / 2)]!;
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    // Regression ceiling — the honest measured number goes in docs/benchmarks.md.
    expect(p50).toBeLessThan(250);
    process.stderr.write(`[bench] snapshot p50=${p50}ms p95=${p95}ms n=${samples.length}\n`);
  });
});
