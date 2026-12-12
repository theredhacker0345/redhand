import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CdpClient } from "@redhand/core";
import type { BrowserSession } from "../src/session.js";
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
const d = run ? describe : describe.skip; // @integration — real browser required

let browser: BrowserHandle | null = null;
let fixtures: FixtureServer | null = null;
let crossFixtures: FixtureServer | null = null;

/** Narrow the harness handles without non-null assertions (lint contract). */
function ctx(): { session: BrowserSession; fixtures: FixtureServer } {
  if (browser === null || fixtures === null) {
    throw new Error("integration harness not initialized");
  }
  return { session: browser.session, fixtures };
}

d("e2e: real CDP attach (headless Chromium)", () => {
  beforeAll(async () => {
    browser = await launchBrowser();
    // Which loopback form does THIS browser accept? (some Windows builds
    // reject IPv4 literals — see probeLoopback)
    const hostForm = await probeLoopback(browser.session);
    crossFixtures = await serveFixtures(hostForm); // second origin for the cross-origin frame
    fixtures = await serveFixtures(hostForm, crossFixtures.origin);
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    await fixtures?.close();
    await crossFixtures?.close();
  });

  it("attaches through BrowserSession.connect({ port }) and snapshots a plain page", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/shadow.html"));
    const snap = await session.snapshot();
    expect(snap.elements.length).toBeGreaterThan(0);
    expect(snap.rendered).toContain("Plain button");
  });

  it("snapshots a require-trusted-types-for page without crashing (Trusted Types fix)", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/tt/trusted-types.html"));
    const snap = await session.snapshot();
    expect(snap.elements.length).toBeGreaterThan(0);
    const banner = (await session.evaluate(
      "document.getElementById('redhand-overlay-banner') !== null",
    )) as boolean;
    expect(banner).toBe(true);
    const note = (await session.evaluate(
      "document.getElementById('tt-note') ? document.getElementById('tt-note').textContent : null",
    )) as string | null;
    expect(note).toBe("TT note present");
  });

  it("pierces open + closed + nested shadow roots and marks container origin", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/shadow.html"));
    const snap = await session.snapshot();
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
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/frames.html"));
    // give the iframes a beat to load
    await new Promise((r) => setTimeout(r, 500));
    const snap = await session.snapshot();
    const framed = snap.elements.find((e) => e.text === "Framed action");
    expect(framed).toBeDefined();
    expect(framed?.inFrame).toBe(true);
    expect(snap.piercing.sameOriginFrames).toBe(1);
    expect(snap.piercing.crossOriginFramesSkipped).toBe(1);
    // composed rect = iframe position + element position inside the frame
    const rect = (await session.evaluate(
      `__redhand.liveRect(${framed?.index ?? 0}).rect`,
    )) as { x: number } | null;
    expect(rect).not.toBeNull();
    const iframeLeft = (await session.evaluate(
      "document.getElementById('same').getBoundingClientRect().left",
    )) as number;
    expect(rect?.x).toBeGreaterThan(iframeLeft);
  });

  it("raises a typed NOT_ATTACHED for stale indices after navigation", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/shadow.html"));
    const snap = await session.snapshot();
    const staleIndex = snap.elements[0]?.index ?? 0;
    await session.navigate(fx.url("/tables.html"));
    await expect(session.click(staleIndex, "fast")).rejects.toMatchObject({ code: "NOT_ATTACHED" });
  });

  it("keeps snapshot latency honest on the benchmark fixture", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/bench.html"));
    await session.snapshot(); // warm-up (executor install, first paint)
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = Date.now();
      await session.snapshot();
      samples.push(Date.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length / 2)] ?? 0;
    const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;
    // Regression ceiling — the honest measured number goes in docs/benchmarks.md.
    expect(p50).toBeLessThan(250);
    process.stderr.write(`[bench] snapshot p50=${p50}ms p95=${p95}ms n=${samples.length}\n`);
  });

  it("browser_extract pulls header-keyed rows, cell arrays and redacted cards", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/tables.html"));
    await session.snapshot();
    const users = await session.extract({ selector: "#users" });
    expect(users.tables).toHaveLength(1);
    expect(users.tables[0]?.headers).toEqual(["Name", "Role", "Repo"]);
    expect(users.tables[0]?.rows[0]).toEqual({ Name: "Ada", Role: "admin", Repo: "redhand" });
    expect(users.tables[0]?.rows).toHaveLength(3);

    const raw = await session.extract({ selector: "#raw" });
    expect(raw.tables[0]?.rows).toEqual([["r1c1", "r1c2"], ["r2c1", "r2c2"]]);

    const cards = await session.extract({ selector: "#cards li" });
    expect(cards.records).toHaveLength(2);
    expect(cards.records[0]?.["text"]).toContain("Alice");
    expect(cards.records[0]?.["note"]).toBe("first note");
    expect(cards.records[1]?.["api_key"]).toBe("[REDACTED credential field]");
    expect(cards.records[1]?.["href"]).toContain("token=[REDACTED]");
    expect(cards.records[1]?.["href"]).not.toContain("abcdef123456789");
  });

  it("browser_fill fills every field type and reports per-field status", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/form.html"));
    const snap = await session.snapshot();
    expect(snap.elements.length).toBeGreaterThan(5);
    const fill = await session.fill(
      [
        { field: "Full name", value: "Ada Lovelace" },
        { field: "Email address", value: "ada@analytical.engines" },
        { field: "Phone number", value: "+15550001111" },
        { field: "Role", value: "admin" },
        { field: "Newsletter", value: "true" },
        { field: "Plan", value: "pro" },
        { field: "Bio", value: "First programmer." },
        { field: "csrf", value: "should-not-match" },
      ],
      "fast",
    );
    const results = fill.results;
    expect(results).toHaveLength(8);
    for (let i = 0; i < 7; i++) {
      expect(results[i]?.["ok"]).toBe(true);
    }
    // hidden csrf input is deliberately not matched
    expect(results[7]).toMatchObject({ ok: false });
    expect(String(results[7]?.["error"])).toContain("no visible field matches");

    // submit and verify the form state through the page's own dump
    const submit = snap.elements.find((e) => e.text === "Save profile");
    expect(submit).toBeDefined();
    await session.click(submit?.index ?? 1, "fast");
    const dump = (await session.evaluate(
      "document.getElementById('dump').textContent",
    )) as string;
    const parsed = JSON.parse(dump) as Record<string, string>;
    expect(parsed["name"]).toBe("Ada Lovelace");
    expect(parsed["email"]).toBe("ada@analytical.engines");
    expect(parsed["phone"]).toBe("+15550001111");
    expect(parsed["role"]).toBe("admin");
    expect(parsed["newsletter"]).toBe("on");
    expect(parsed["plan"]).toBe("pro");
    expect(parsed["bio"]).toBe("First programmer.");
    expect(parsed["csrf"]).toBe("token-invisible"); // untouched
  });

  it("browser_await waits out conditions and times out with a typed error", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/await.html"));
    const trigger = (await session.snapshot()).elements.find((e) => e.text === "Run async work");
    expect(trigger).toBeDefined();
    await session.click(trigger?.index ?? 1, "fast");
    const met = await session.waitFor(
      { text: "Loaded marker 42", selector: "button.result-action", gone: "Spinner frame", urlContains: "await.html" },
      6_000,
    );
    expect(met.met).toBe(true);
    expect(met.selectorCount).toBe(1);
    await expect(session.waitFor({ text: "this text never appears" }, 700)).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });

  it("browser_screenshot supports element clip and highlight plumbing", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/form.html"));
    const snap = await session.snapshot();
    const submit = snap.elements.find((e) => e.text === "Save profile");
    expect(submit).toBeDefined();
    const clipped = await session.screenshot({ clipElementIndex: submit?.index ?? 1, highlightIndex: submit?.index ?? 1 });
    expect(clipped.startsWith("iVBOR")).toBe(true); // PNG magic in base64
    const full = await session.screenshot();
    expect(full.startsWith("iVBOR")).toBe(true);
    // the highlight overlay must be removed after capture
    const overlayGone = (await session.evaluate(
      "document.getElementById('redhand-highlight-overlay') === null",
    )) as boolean;
    expect(overlayGone).toBe(true);
  });

  it("browser_console captures console noise and page errors, scrubbed", async () => {
    const { session, fixtures: fx } = ctx();
    await session.navigate(fx.url("/console-noise.html"));
    await new Promise((r) => setTimeout(r, 600));
    const entries = session.console();
    const levels = entries.map((e) => e.level);
    expect(levels).toContain("log");
    expect(levels).toContain("warning");
    expect(levels).toContain("error");
    expect(levels).toContain("pageerror");
    const pageError = entries.find((e) => e.level === "pageerror");
    expect(pageError?.text).toContain("boom from fixture");
    // the fixture logs a secret-shaped token — it must never survive scrubbing
    const leaked = entries.find((e) => e.text.includes("leaked as"));
    expect(leaked).toBeDefined();
    expect(leaked?.text).toContain("[REDACTED]");
    expect(leaked?.text).not.toContain("ghp_");
  });

  it("browser_downloads captures the download lifecycle end to end", async () => {
    const { session, fixtures: fx } = ctx();
    if (browser === null) {
      throw new Error("integration harness not initialized");
    }
    const downloadDir = mkdtempSync(path.join(tmpdir(), "redhand-dl-"));
    // route the browser's downloads to a temp dir via a browser-level connection
    const { wsUrl } = await CdpClient.discover(browser.port, browser.host);
    const browserLevel = await CdpClient.connect(wsUrl);
    await browserLevel.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloadDir,
      eventsEnabled: true,
    });
    try {
      await session.navigate(fx.url("/download.html"));
      const link = (await session.snapshot()).elements.find((e) => e.text === "Download report");
      expect(link).toBeDefined();
      await session.click(link?.index ?? 1, "fast");
      let completed: { filename?: string; state: string } | null = null;
      for (let i = 0; i < 20 && completed === null; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const { entries, available } = session.downloads();
        expect(available).toBe(true);
        completed = entries.find((e) => e.state === "completed") ?? null;
      }
      expect(completed).not.toBeNull();
      expect(completed?.filename).toBe("report.csv");
      const files = readdirSync(downloadDir);
      expect(files.some((f) => f.includes("report.csv"))).toBe(true);
    } finally {
      browserLevel.close();
      rmSync(downloadDir, { recursive: true, force: true });
    }
  });
});
