# Test plan

Coverage floors are hard CI gates. Bridge is manual-only (MV3 service workers need a real browser).

## packages/core — floor: 85% lines

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| id correlation by frame id | unit (fixture socket) | responses route to the right command | no |
| zod schema applied to results | unit (fixture socket) | inbound payloads cross a zod boundary | no |
| VALIDATION on schema mismatch | unit (fixture socket) | malformed results surface as typed errors | no |
| CDP error → CDP_ERROR | unit (fixture socket) | browser-side errors are not swallowed | no |
| TIMEOUT on missing response | unit (fixture socket) | hung commands fail with typed timeout | no |
| event dispatch (global + session-scoped) | unit (fixture socket) | flatten sessions scope events correctly | no |
| socket close rejects pending | unit (fixture socket) | disconnects never hang callers | no |
| malformed frames dropped | unit (fixture socket) | garbage frames don't kill the client | no |
| unsubscribe stops delivery | unit (fixture socket) | handler teardown works | no |
| getTargets zod envelope | unit (fixture socket) | {targetInfos:[...]} unwraps to typed targets | no |
| snapshot/liveRect/focus/select/scroll via fixture | unit (fixture socket) | index-layer orchestration + validation paths | no |
| discover parses /json/version (fetch stub) | unit (fetch stub) | endpoint discovery + zod | no |
| discover DISCOVER_FAILED | unit (fetch stub) | unreachable endpoint → typed error | no |
| adaptWsSocket delegation | unit (fake ws object) | ws adapter wires all five SocketLike methods | no |
| real Brave: snapshot over live CDP | integration (`// @integration`) | end-to-end against a running browser | yes (RUN_INTEGRATION=1) |

```ts
// packages/core/vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
      thresholds: { lines: 85, functions: 80 },
    },
  },
});
```

## packages/executor — floor: 90% lines

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| version marker + idempotent install | unit (happy-dom + eval) | source is self-guarding | no |
| indexes visible interactive elements | unit (happy-dom fixture HTML) | discovery + index ordering from 1 | no |
| excludes blacklisted/invisible/zero-size | unit (happy-dom fixture HTML) | filters hold | no |
| overlap pruning keeps inner element | unit (happy-dom fixture HTML) | nested dupes (≥0.8 ratio) collapse | no |
| data-redhand-id annotate + clear | unit (happy-dom fixture HTML) | annotation contract | no |
| liveRect / focus / selectOption / scrollIntoView | unit (happy-dom fixture HTML) | action support surface | no |
| pointer-cursor divs are candidates | unit (happy-dom fixture HTML) | cursor heuristic | no |
| real page: full snapshot vs executor | integration (`// @integration`) | behavior on a real website | yes (RUN_INTEGRATION=1) |

```ts
// packages/executor/vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      thresholds: { lines: 90, functions: 85 },
    },
  },
});
```

## packages/humanize — floor: 80% lines

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| seeded RNG determinism | unit | same seed → same stream | no |
| Rng int/normal bounds | unit | sampling stays in range | no |
| Fitts duration clamps + monotonicity | unit | duration band [180,900] grows with distance | no |
| mousePath lands exactly on target | unit (seeded) | final point = target, no jitter | no |
| mousePath delay positivity + determinism | unit (seeded) | dispatch plan is stable | no |
| overshoot corrects back to target | unit (seeded) | correction segment exists | no |
| cadence char accounting (0 typos) | unit (seeded) | every char typed once | no |
| cadence word-boundary pauses | unit (seeded) | pauses land after spaces | no |
| cadence typo insert+erase pairs | unit (seeded) | typo-and-correct accounting | no |

```ts
// packages/humanize/vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
      thresholds: { lines: 80, functions: 75 },
    },
  },
});
```

## packages/mcp — floor: 85% lines

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| attach → executor install → snapshot | unit (RoutingSocket fixtures) | session wiring end-to-end without a socket | no |
| network event buffer capture | unit (fixture event frames) | request/response ring buffer updates | no |
| natural typing = one trusted insertText | unit (RoutingSocket fixtures) | bulk fill path | no |
| ghost typing = cadence with ≥n inserts | unit (RoutingSocket fixtures) | per-char dispatch path | no |
| key press → mapped virtual key codes | unit (RoutingSocket fixtures) | Input.dispatchKeyEvent mapping | no |
| screenshot base64 | unit (RoutingSocket fixtures) | capture + zod envelope | no |
| unknown key → typed VALIDATION | unit (RoutingSocket fixtures) | error discipline | no |
| every tool handler yields content | unit (fixture session) | all 26 tools execute | no |
| headed attach never activates the tab | unit (TabSocket fixtures) | focus-free background operation (v4.1.0) | no |
| headless attach activates; bringToFront opt-in | unit (TabSocket fixtures) | activation policy per attach mode | no |
| per-call tab:<targetId> routes + default op untouched | unit (TabSocket fixtures) | parallel multi-tab without switching | no |
| createTab opens background in headed | unit (TabSocket fixtures) | new tabs never steal focus | no |
| re-attach replaces the tab's session cleanly | unit (TabSocket fixtures) | one op per tab, no session drift | no |
| download policy silent → allow wire-exact, detach restores default | unit (RoutingSocket fixtures) | Browser.setDownloadBehavior state machine incl. failed-restore retry (v4.2.0) | no |
| downloadWait resolves on completed/canceled, typed TIMEOUT on expiry | unit (RoutingSocket fixtures) | download→path loop-closer (v4.2.0) | no |
| download handlers bind once per connection | unit (RoutingSocket fixtures) | no duplicate pushes on re-attach (v4.2.0) | no |
| click variants wire-exact (button bitmask, rising click counts, holdMs) | unit (RoutingSocket fixtures) | right/middle/double/triple/hold dispatch (v4.2.0) | no |
| variant clicks + holdMs fail typed TIMEOUT in occluded tabs | unit (RoutingSocket fixtures) | DOM fallback covers plain left clicks only (v4.2.0) | no |
| drag: graded pressed-mouse path, every held move names its button | unit (RoutingSocket fixtures) | Chrome's drag controller needs graded movement + button identity — found live on Chromium 160 (v4.2.0) | no |
| drag drives native HTML5 dragstart/drop on a real page | integration (`// @integration`) | the pressed-mouse path carries the browser's own DnD pipeline (v4.2.0) | yes (RUN_INTEGRATION=1) |
| pre-click dwell fires before the first press of every click | unit (RoutingSocket fixtures) | humanize dwell preserved through the pressSequence refactor (v4.2.0) | no |
| vanished index → typed NOT_ATTACHED | unit (fixture session) | stale-index failure path | no |
| real Brave: click + type + network on a live tab | integration (`// @integration`) | full operator loop | yes (RUN_INTEGRATION=1) |

```ts
// packages/mcp/vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
      thresholds: { lines: 85, functions: 80 },
    },
  },
});
```

## packages/cli — floor: 60% lines

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| parseArgs command + --port | unit | flag parsing | no |
| unknown command → help | unit | graceful degradation | no |
| bare flags → boolean strings | unit | setup flags parse | no |
| invalid port ignored | unit | defensive arg handling | no |
| --browser value captured | unit | setup customization | no |
| setup wizard + shortcut creation | integration | real platform integration | yes (manual on Windows) |

```ts
// packages/cli/vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
      thresholds: { lines: 60, functions: 55 },
    },
  },
});
```

## bridge/ — manual only

MV3 service workers require a real browser; CI cannot run them headless. Manual checklist lives in `docs/security.md`.

## v0.3.0 additions

### packages/executor — piercing + tool substrates (same 90% floor)

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| no `.innerHTML`/`insertAdjacentHTML`/`document.write` in source | unit (source scan) | Trusted Types safety by construction | no |
| cursor SVG via createElementNS; card/toast via textContent | unit (happy-dom) | overlays build without injection sinks | no |
| open shadow root indexed with `(shadow)` marker | unit (happy-dom) | open-root piercing | no |
| CLOSED shadow root indexed via the attachShadow patch | unit (happy-dom) | closed-root piercing (el.shadowRoot can never reveal these) | no |
| nested shadow roots + piercing counters | unit (happy-dom) | depth-first composition | no |
| slot projection indexed exactly once | unit (happy-dom) | slotted light-DOM handling | no |
| clear() removes annotations inside shadow trees | unit (happy-dom) | annotation hygiene across trees | no |
| detached element → liveRect null (stale index) | unit (happy-dom) | no 0x0 corner clicks after DOM removal | no |
| same-origin iframe content indexed with composed rects | unit (happy-dom, fake contentDocument) | offset composition math | no |
| cross-origin iframe skipped + counted | unit (happy-dom, throwing contentDocument) | typed safe skip | no |
| composed liveRect inside frames | unit (happy-dom) | frame clicks target the right point | no |
| in-process cross-origin frame merge (fixture session) | getFrameTree → isolated world → merged snapshot with composed rects, piercing counter | no |
| act-path merged⇄local index translation (fixture session) | click/type on frame elements dispatch via translated local indexes at composed coordinates | no |
| select/upload on frame elements refuse typed | VALIDATION error naming the workaround | no |
| implicit ARIA role annotation | textbox/checkbox/radio/button/link/combobox from tag+type semantics; explicit role wins; discovery set unchanged | no |
| renderSnapshot emits [role=…] | the documented line format parses back deterministically | no |
| screenshot masking parity with snapshot redaction (issue #2) | shadow-root (open+closed), same-origin frame offsets composed, td/div carriers masked, budget-bounded | no |
| print-to-PDF returns an absolute path | Page.printToPDF → file, path in the result | no |
| domClick dispatches bubbling MouseEvent | unit (happy-dom) | occluded-tab fallback substrate | no |
| highlight/unhighlight overlay lifecycle | unit (happy-dom) | screenshot highlight | no |
| findFields: label/aria/name/id/placeholder/index matching | unit (happy-dom) | fill matching rules | no |
| findFields: ambiguity reported, radio groups resolved by value | unit (happy-dom) | no guessing on collisions | no |
| findFields: invisible fields unmatched (cannot take trusted input) | unit (happy-dom) | honest per-field errors | no |
| extract: header tables → keyed rows; headerless → cell arrays | unit (happy-dom) | table collector | no |
| extract: cards → field maps with redacted controls + scrubbed hrefs | unit (happy-dom) | redaction in new outputs | no |
| extract: anchorIndex without selector; zero-match selector | unit (happy-dom) | contract edges | no |
| checkAwait: text present/gone, selector count, pierced content | unit (happy-dom) | await substrate | no |

### packages/core — new boundaries (same 85% floor)

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| discover(port, host) honors a custom host | unit (fetch stub) | REDHAND_CDP_HOST plumbing | no |
| snapshot envelope {elements, piercing, tampered} validated | unit (fixture socket) | new executor contract | no |

### packages/mcp — new tools (same 85% floor)

| Test | Type | What it proves | Skip in CI? |
|---|---|---|---|
| fill orchestration: text/select/radio paths through the dial | unit (fixture socket) | per-field actions + status | no |
| fill per-field errors surface without aborting the batch | unit (fixture socket) | ambiguous match handling | no |
| await: condition met + elapsed; typed TIMEOUT with last state | unit (fixture socket) | semantic waits | no |
| await: urlContains + count conditions | unit (fixture socket) | condition composition | no |
| console buffer: console calls scrubbed, pageerror entries, since filter | unit (fixture socket events) | observability ring + redaction | no |
| download buffer: willBegin + progress transitions, URL redaction | unit (fixture socket events) | lifecycle capture | no |
| download channel unavailable when the browser-level call is rejected | unit (fixture socket) | honest bridge-mode reporting | no |
| click fallback: input timeout → DOM-level click with warning | unit (hanging fixture socket) | occluded-tab recovery | no |
| click fallback failure stays a typed error | unit (hanging fixture socket) | no silent failures | no |
| screenshot: clip params + highlight/unhighlight/mask call order | unit (fixture socket) | capture plumbing | no |
| screenshot: plain capture has no clip; vanished index → NOT_ATTACHED | unit (fixture socket) | contract edges | no |
| toast script built with DOM APIs (no innerHTML) | unit (source scan) | Trusted Types on the user's other tabs | no |
| CLI version drift vs mcp package + bridge manifest | unit (file read) | the 0.1.0-banner class of bug is dead | no |

### e2e — real-CDP integration harness (`packages/mcp/e2e`, RUN_INTEGRATION=1)

Headless Chromium launched with `--remote-debugging-port`, attached via the production
`BrowserSession.connect({ port, host })` path — no automation framework in between. The
harness parses the `DevTools listening on` line and falls back across candidate hosts
(field reality: a Windows Brave build bound the debug port to the LAN interface only),
and probes which loopback address form the browser accepts (the same build rejects
IPv4-literal URLs with `ERR_ADDRESS_INVALID`; `[::1]`/localhost work).

| Test | What it proves | Skip in CI? |
|---|---|---|
| attach + snapshot a plain page | the production attach path works | yes (integration job on ubuntu) |
| snapshot on a `require-trusted-types-for 'script'` page | the Trusted Types fix against a real CSP | yes |
| open + closed + nested shadow piercing with container markers | the headline feature on a real engine | yes |
| same-origin iframe descent + cross-origin typed skip | composed rects + safe skip, live | yes |
| stale index → typed NOT_ATTACHED after navigation | index lifecycle | yes |
| snapshot latency on the benchmark fixture | honest perf ceiling (p50 < 250ms gate; real numbers in docs/benchmarks.md) | yes |
| cross-origin iframe payment through the merged snapshot | t09 of OperatorBench; frame fields typed and paid via postMessage-verified state | yes |
| browser_extract on fixture tables/cards | structured extraction incl. redaction | yes |
| browser_fill on a full form, verified via the page's own FormData dump | every field type end-to-end | yes |
| browser_await on a real async page (met + typed timeout) | semantic waits live | yes |
| browser_console captures live console noise + uncaught error, scrubbed | observability live | yes |
| browser_downloads drives a real download to disk | lifecycle capture live | yes |
| browser_screenshot clipped + highlighted capture | screenshot upgrades live | yes |

CI runs the harness in a dedicated `integration` job (ubuntu, Chrome-for-Testing via
`@puppeteer/browsers`, no repo dependency added). Unit gates stay hermetic.
