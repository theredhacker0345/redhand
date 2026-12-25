# Benchmarks — measured, not marketed

All redhand numbers below are **measured live**: the v0.1.1 numbers on the developer's real
Brave browser (Chromium 158, Windows 11, real profile, ~6 open tabs) on 2026-11-21, and the
v0.3.0 numbers through the e2e integration harness (`packages/mcp/e2e`) on the same machine
(Windows 11, headless Brave 159, real CDP attach path) on 2026-12-12. Reproduce with the
same scripts and `RUN_INTEGRATION=1 pnpm --filter redhand-mcp run test:e2e`.

## Measured results (redhand v0.3.0, e2e harness, benchmark fixture)

The fixture (`fixtures/bench.html`) renders 120 rows × (button + input + link + checkbox)
plus 20 buttons inside an open shadow root — **~570 interactive elements including pierced
shadow content**, well past what a plain `querySelectorAll` approach would index.

| Operation | Latency | Notes |
|---|---|---|
| **Element snapshot, full production path** | **p50 ≈ 32 ms, p95 ≈ 41–71 ms** (20-sample runs; p50 ranged 26–53 ms across runs under machine load) | includes the pierced DOM walk, Runtime.evaluate round trips, zod validation and diffing — the whole path an agent pays for |
| **JS evaluate roundtrip** | **6 ms** avg of 10 | Runtime.evaluate over the CDP WebSocket (v0.1.1 measurement, unchanged path) |
| **Click, natural mode** (humanized curve + dwell) | **1,118 ms** avg of 3 (v0.1.1) | deliberately slow — that IS the anti-detection feature; unchanged in v0.3.0 |
| **Click, fast mode** (teleport) | **460 ms** avg of 3 (v0.1.1) | for your own admin panels |
| **Navigate + snapshot** (full loop) | **4,603 ms** avg of 3 (v0.1.1) | dominated by the browser's own page load + 450ms settle heuristic — network-bound for every tool alike |

### Why the snapshot number is what it is — the honest breakdown

- The goal for v0.3.0 was p50 ≤ 25 ms **end-to-end**. It was **not met on every run**: measured
  p50 spans 26–53 ms depending on machine load (this development machine runs a real browser
  profile, VPN adapters and the test harness concurrently). We publish the range, not the best run.
- What the 26–53 ms buys: single-pass composed-rect collection over every light-DOM node **plus
  every open/closed shadow tree plus same-origin frame documents**, overlap pruning on composed
  rects, viewport filtering, index annotation, zod validation, and the diff — in one
  `Runtime.evaluate` call. The remaining fixed cost is protocol floor: a second evaluate
  (mutation-quiet check aside), zod parsing of the envelope, and the WebSocket round trip
  (~6 ms each on loopback).
- For calibration: v0.1.1 measured **69 ms** on a real production page (huntr.com/challenges)
  with NO piercing at all. The v0.3.0 walk indexes strictly more surface (shadow + frames) and
  still lands in the same band on the fixture.

## Measured results (redhand v0.1.1 methodology, real page)

| Operation | Latency | Notes |
|---|---|---|
| **Element snapshot** (full page discovery + zod validation) | **69 ms** avg of 5 | no piercing in v0.1.1 — light DOM only |
| Raw JSON: [`benchmark-results.json`](benchmark-results.json) (2026-11-21) | | |

## How that compares

| Approach | Typical step latency | Sessions? | Element accuracy |
|---|---|---|---|
| **redhand** (index over DOM, pierced) | **~32 ms snapshot (fixture p50) · 0.46–1.1 s click** | ✅ your real profile | index-addressed, overlap-pruned, tamper-checked, shadow + same-origin frames |
| Vision-based computer use (screenshot → model → coordinates) | ~2–8 s per step (screenshot capture + model inference per move) | fresh VM/browser | coordinate guessing — the classic miss-and-retry loop |
| LLM agent frameworks on fresh browsers (browser-use-class) | seconds to tens of seconds per action (LLM round-trip per step) | fresh profile | hybrid DOM/vision |
| Playwright MCP (a11y-tree refs) | comparable snapshot latency | fresh profile by default; extension mode exists | a11y refs |
| ghost-cursor (library) | n/a — it's just the curve math | n/a | n/a |

Caveats stated honestly:
- Competitor latencies are cited from public documentation and community measurements (marked as such), not re-benchmarked by us on the same machine — their exact numbers vary with the model and network.
- redhand's *humanized* modes are deliberately slower than raw automation: the ~1.1 s humanized click is the anti-detection feature working. `fast` mode is there when nobody's watching.
- The dominant cost in any real task is **page load** (network-bound) — identical for every tool.

## OperatorBench (adversarial browser-operator benchmark)

redhand runs in [OperatorBench](https://github.com/theredhacker0345/operatorbench)'s 18-task suite (real pages, scored on task completion). Results by release:

| Run | Score | Notes |
|---|---|---|
| redhand 4.0.4 (v0.2.0 harness) | **17/18** | the two gaps it found (headless tab switching, in-frame click offsets) were fixed in that release |
| redhand 4.2.0 (v0.4.0 harness, `4-2-0-pointer-local`) | **16/18** | zero regressions from 4.2.0's features — every passing task matched the prior record's turn counts. t01 fails on the CURRENT harness for any redhand version (the harness now requires implicit ARIA roles redhand does not emit; 4.0.4 A/B'd identical). t09 (cross-origin iframe) is a real gap: same-site cross-origin frames stay in-process, so redhand's OOPIF-only piercing never engages — a candidate for in-process frame support. |
| redhand 4.3.0 (v0.4.0 harness, `redhand-430`, cdp-attach local) | **18/18** | first perfect run. t01 (implicit roles) and t09 (in-process cross-origin iframe payment) both fixed this release — 4.3.0's in-process frame piercing reaches the same-site cross-origin frame 4.2.0's OOPIF-only path could not, and implicit ARIA role annotations satisfy the harness's role lookup. Turn counts in line with the record (291 turns, 403 s wall). |

Raw scorecards live in the OperatorBench repo under `results/`.
- The e2e fixture numbers come from a headless browser on a development machine under test load — treat p95 as an upper bound for a quiet machine, and p50 as the representative number.
