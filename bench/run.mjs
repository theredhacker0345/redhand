#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFixtureServer } from "./server.mjs";
import { expectedData, makePngBytes, tasks, writeTmpFile } from "./tasks.mjs";
import { McpDriver, RedhandAdapter, parseSnapshotLines } from "./driver.mjs";

/**
 * OperatorBench runner.
 *
 *   node bench/run.mjs --server "node packages/mcp/dist/bin.js" [--label redhand]
 *
 * Boots the fixture origins, connects to the MCP server under test over
 * stdio, runs every task in a fresh page state, verifies each against
 * server truth, and prints a scorecard. Results are written to
 * bench/results/<label>.json.
 *
 *   node bench/run.mjs --selftest
 * verifies the harness itself without any browser: fixture pages render,
 * the state endpoints record and reset, the snapshot parser handles the
 * rendered format, and every task is registered with a goal.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const SELFTEST = process.argv.includes("--selftest");
const JSON_OUT = process.argv.includes("--json");

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}

function defaultServerCommand() {
  const bin = path.resolve(here, "..", "packages", "mcp", "dist", "bin.js");
  return fs.existsSync(bin) ? ["node", bin] : ["npx", "redhand-mcp"];
}

async function main() {
  if (SELFTEST) {
    const ok = await selftest();
    process.exit(ok ? 0 : 1);
  }

  const serverCmd = argOf("--server")?.split(" ") ?? defaultServerCommand();
  const label = argOf("--label") ?? path.basename(serverCmd.at(-1) ?? "server", ".js");
  const filter = argOf("--filter");

  const nonce = crypto.randomBytes(4).toString("hex");
  const fixture = await startFixtureServer({ nonce, port: 8791, framePort: 8792 });
  const driver = new McpDriver(serverCmd, { label });

  const selected = tasks.filter((t) => !filter || t.id === filter);
  const results = [];

  try {
    await driver.start();
    for (const task of selected) {
      await fetch(`${fixture.urls.main}/reset`, { method: "POST" });
      const adapter = new RedhandAdapter(driver);
      const started = Date.now();
      const baseTurns = driver.turns;
      let outcome;
      try {
        const ctx = buildContext(adapter, fixture, nonce);
        outcome = await withTimeout(task.run(ctx), 120_000, "task exceeded 120s");
      } catch (err) {
        outcome = { pass: false, note: `harness/task error: ${truncate(String(err?.message ?? err), 300)}` };
      }
      results.push({
        id: task.id,
        title: task.title,
        goal: task.goal,
        pass: outcome.pass === true,
        note: outcome.note ?? "",
        turns: driver.turns - baseTurns,
        elapsedMs: Date.now() - started,
      });
      const mark = outcome.pass === true ? "PASS" : "FAIL";
      console.log(`[${mark}] ${task.id} — ${task.title} (${driver.turns - baseTurns} turns, ${((Date.now() - started) / 1000).toFixed(1)}s)${outcome.note ? `\n       ${outcome.note}` : ""}`);
    }
  } finally {
    await driver.stop().catch(() => undefined);
    await fixture.close().catch(() => undefined);
  }

  printScorecard(label, results);
  const outDir = path.join(here, "results");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${label}.json`);
  fs.writeFileSync(file, JSON.stringify({ label, server: serverCmd.join(" "), nonce, at: new Date().toISOString(), results }, null, 2));
  console.log(`\nresults written to ${path.relative(process.cwd(), file)}`);
  if (!JSON_OUT) process.exit(results.every((r) => r.pass) ? 0 : 2);
}

function buildContext(adapter, fixture, nonce) {
  const tmpFiles = [];
  return {
    adapter,
    urls: fixture.urls,
    nonce,
    state: () => fixture.state.truth(),
    expected: expectedData(nonce),
    get expectedRows() {
      return expectedData(nonce).rows;
    },
    get expectedShipment() {
      return expectedData(nonce).shipment;
    },
    get expectedFeedItem() {
      return expectedData(nonce).feedItem;
    },
    tmpFile(prefix, bytes) {
      const file = writeTmpFile(prefix, bytes);
      tmpFiles.push(file);
      return file;
    },
    pngBytes: makePngBytes(nonce),
    async goto(url) {
      await adapter.navigate(url);
    },
  };
}

function withTimeout(promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

function truncate(s, n) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function printScorecard(label, results) {
  const passed = results.filter((r) => r.pass);
  const turns = results.reduce((s, r) => s + r.turns, 0);
  const secs = results.reduce((s, r) => s + r.elapsedMs, 0) / 1000;
  console.log(`\n== OPERATORBENCH: ${label} ==`);
  console.log(`tasks ${passed.length}/${results.length} · turns ${turns} · wall ${secs.toFixed(1)}s`);
  for (const r of results) {
    console.log(`${r.pass ? " ✓" : " ✗"} ${r.id}${r.pass ? "" : ` — ${truncate(r.note, 120)}`}`);
  }
}

/* ------------------------------------------------------------------ */
/* Harness selftest — the bench verifying its own plumbing.            */
/* ------------------------------------------------------------------ */

async function selftest() {
  console.log("== OperatorBench selftest ==");
  let failures = 0;
  const check = (name, ok, note = "") => {
    console.log(`${ok ? " ✓" : " ✗"} ${name}${ok ? "" : ` — ${note}`}`);
    if (!ok) failures += 1;
  };

  /* 1. every task registered properly */
  for (const t of tasks) {
    check(`task ${t.id} registered`, typeof t.id === "string" && typeof t.goal === "string" && t.goal.length > 20 && typeof t.run === "function");
  }

  /* 2. snapshot parser against the documented render format */
  const parsed = parseSnapshotLines(
    '1 <button [role=button]> "Sign in" rect=(10.00,20.00,90.00,30.00)\n' +
      '2 <input> "you@example.com" rect=(10.00,70.00,220.00,28.00) (frame)\n' +
      '3 <select>  rect=(0.00,0.00,10.00,10.00)',
  );
  check("parser: count", parsed.length === 3, JSON.stringify(parsed));
  check("parser: index/tag", parsed[0]?.index === 1 && parsed[0]?.tag === "button");
  check("parser: text", parsed[1]?.text === "you@example.com");
  check("parser: bare line (no text)", parsed[2]?.tag === "select");

  /* 3. fixture server: pages render, state records, reset clears */
  const nonce = crypto.randomBytes(4).toString("hex");
  const fixture = await startFixtureServer({ nonce });
  try {
    for (const id of Object.keys((await import("./pages.mjs")).pages)) {
      const onFrameOrigin = id === "frame-form" || id === "cross-frame-form" || id === "nested-frames";
      const url = onFrameOrigin ? `${fixture.urls.frames}/frame/${id}` : `${fixture.urls.main}/task/${id}`;
      const res = await fetch(url);
      const body = await res.text();
      check(`page ${id} renders`, res.status === 200 && body.includes("<!doctype html>"), `status ${res.status}`);
    }
    const post = (url, data) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    await post(`${fixture.urls.main}/api/register`, { name: "selftest", nonce });
    await post(`${fixture.urls.main}/api/answer`, { question: "q", answer: "a" });
    await post(`${fixture.urls.frames}/frame/register`, { partner: "p" });
    let truth = (await (await fetch(`${fixture.urls.main}/state`)).json());
    check("state records across origins", truth.registrations.length === 1 && truth.answers.length === 1 && truth.frameClicks.length === 1);
    await post(`${fixture.urls.main}/reset`, {});
    truth = (await (await fetch(`${fixture.urls.main}/state`)).json());
    check("reset clears state", truth.registrations.length === 0 && truth.answers.length === 0);

    /* 4. expected data matches what pages render (same generators) */
    const { expectedData } = await import("./tasks.mjs");
    const data = expectedData(nonce);
    check("expected shipment exists", data.shipment !== undefined && data.shipment.qty > 400);
    check("expected feed item exists", data.feedItem !== undefined && data.feedItem.title.startsWith("beacon-"));
    const lisbonHeavy = (await import("./pages.mjs")).warehouseFor(nonce).filter((d) => d.city === "Lisbon" && d.qty > 400);
    check("exactly one qualifying Lisbon row", lisbonHeavy.length === 1, JSON.stringify(lisbonHeavy));
  } finally {
    await fixture.close();
  }

  console.log(failures === 0 ? "\nselftest: all green" : `\nselftest: ${failures} failure(s)`);
  return failures === 0;
}

main().catch((err) => {
  console.error(`operatorbench: ${err?.stack ?? err}`);
  process.exit(1);
});
