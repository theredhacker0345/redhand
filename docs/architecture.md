# Architecture

## Layers

```
┌────────────────────────────────────────────────────────────────┐
│ AI agent (Claude / Cursor / ZCode / any MCP client / script)   │
└───────────────┬────────────────────────────────────────────────┘
                │ MCP — stdio (v1) / streamable HTTP (phase 2)
┌───────────────▼────────────────────────────────────────────────┐
│ @redhand/mcp — tool definitions + BrowserSession               │
│   26 tools: snapshot · click · type · press · scroll · select  │
│   hover · evaluate · screenshot · wait_settled · network       │
│   tabs · switch_tab · navigate · create_tab · extract · fill   │
│   await · console · downloads · act · upload                   │
│   Per-call tab routing (tab:<targetId>) — parallel multi-tab   │
│   Every action returns state-after (snapshot diff + network)   │
├────────────────────────────────────────────────────────────────┤
│ @redhand/humanize — input dynamics                             │
│   Bezier curves · Fitts durations · dwell · overshoot-correct  │
│   cadence typing (bursts, word pauses, typo-and-correct)       │
│   seeded Rng — deterministic in tests, entropic in prod        │
├────────────────────────────────────────────────────────────────┤
│ @redhand/core — CDP client + index layer                       │
│   thin WebSocket client (id-correlated, session-scoped)        │
│   element index orchestration + zod boundaries                 │
├────────────────────────────────────────────────────────────────┤
│ Chrome DevTools Protocol (WebSocket)                           │
│   Input.dispatch* (trusted events) · Runtime.evaluate          │
│   Page.* · Network.* · Runtime.consoleAPICalled                │
│   Runtime.exceptionThrown · Browser.download*                  │
│   Target.attachToTarget(flatten)                               │
└───────────────┬────────────────────────────────────────────────┘
┌───────────────▼────────────────────────────────────────────────┐
│ @redhand/executor — injected per document                      │
│   data-redhand-id annotation · clickability heuristics         │
│   overlap pruning (≥0.8) · viewport filter · rect collection   │
│   SHADOW DOM + SAME-ORIGIN IFRAME PIERCING (see below)         │
│   field matching · extraction collector · await checks         │
│   DOM-level click fallback · highlight · Trusted-Types-safe    │
│   focus/scroll/select helpers · zero dependencies              │
└────────────────────────────────────────────────────────────────┘
```

## Element discovery piercing (v0.3.0)

The executor walks the light DOM depth-first over `element.children` and, at every node:

1. **Shadow roots** — `attachShadow` is patched at install time (the executor ships via `Page.addScriptToEvaluateOnNewDocument`, so the patch is live before any page script). Every root the page creates is recorded, **including closed roots**, which `el.shadowRoot` can never reveal; open roots also pierce directly. Nested shadow trees recurse with a `(shadow)` marker on every indexed element.
2. **Same-origin iframes** — `contentDocument` is accessed (same-origin only); the frame's subtree is walked with a composed coordinate offset (iframe viewport position + frame-relative rect), so `liveRect(i)` returns top-level viewport coordinates that trusted `Input.dispatch*` events hit directly — clicks, types and extracts work on frame content through ordinary index addressing. Elements get a `(frame)` marker.
3. **Cross-origin iframes (in-page)** — `contentDocument` is `null` or throws. The frame is skipped safely and counted; the snapshot's piercing footer reports `crossOriginFramesSkipped` as a typed note. Never a crash, never a silent miss. The DRIVER pierces what the executor cannot: each cross-origin frame gets a Chrome isolated world (v4.3.0), the same zero-dep executor is installed inside, and the frame's elements merge into the one snapshot with composed viewport coordinates (details below).

The snapshot result is `{ elements, piercing, tampered }`: elements with container markers, the piercing counters (shadow roots pierced / closed roots / same-origin frames descended / cross-origin frames skipped), and the executor's own integrity flag (no extra round trip).

**Known limits, stated honestly:** closed shadow roots created inside a same-origin iframe before the executor's first walk of that frame are not recorded (the patch installs per top-level document; frames get patched lazily when first walked). Slot-projected light-DOM elements are indexed once at their projected position. 

## Cross-origin frame piercing (v4.3.0)

Two paths merge into one indexed snapshot:

1. **OOPiF sessions** (Chromium out-of-process iframes) — the driver auto-attaches to the frame's own target via `Target.attachToTarget` and snapshots it through its own CDP session (v0.3.0 line).
2. **In-process isolated worlds** (v4.3.0) — for cross-origin frames the browser kept in-process (and any frame an OOPiF session has not covered), the driver asks `Page.createIsolatedWorld` (world name `redhand-frame-world`, universal access to that frame's own document), installs the same zero-dep executor inside, and snapshots that world. Frame world handles refresh every snapshot and stale entries prune.

The merge assigns frame elements the next free indexes, composes their rects with the frame's viewport origin (owner `<iframe>` box via `DOM.getFrameOwner` + `DOM.getBoxModel`), and keeps a merged⇄local index map per frame: act paths translate the merged index before touching the frame's executor registry (its own indexes run 1..N). Tools that cannot reach into the isolated world yet (`browser_select`, `browser_upload`) refuse with a typed VALIDATION error naming the workaround. The piercing footer reports `in-process cross-origin frame(s)` honestly.

The isolated world sees only the frame's own origin — the same isolation boundary as an OOPiF session. Nothing cross-origin is reachable through it; the driver gets back exactly what the executor would have gotten in a dedicated session (element text, rects, roles).

## Attach modes

1. **Bridge (default)** — `bridge/` MV3 extension holds the `debugger` permission and relays `chrome.debugger` ⇄ WebSocket loopback. Attaches to an **already-running** browser with zero relaunch. Pairing token in the popup; server-side ping/pong keeps the MV3 service worker alive. Target-scoped only: browser-level channels (download events) are reported unavailable rather than faked.
2. **Debug-port attach** — browser launched with `--remote-debugging-port` → `CdpClient.discover(port, host)` → `connect(webSocketDebuggerUrl)`. `REDHAND_MODE=cdp` skips the hub; `REDHAND_CDP_HOST` covers builds that bind the debug port to a non-loopback interface (observed: Brave 159 on Windows 11 binding the LAN address only).
3. **Launcher** — `redhand setup` writes a desktop shortcut that starts the real profile CDP-ready.

All three feed the same `BrowserSession`; the MCP surface is identical.

## Design invariants

- **Element-index addressing over vision.** The agent reads `snapshot()` output and acts by index; coordinates come from `getBoundingClientRect()` **at action time** (live rects, immune to layout shift between snapshot and click).
- **Trusted input only.** All clicks/keys go through the CDP `Input` domain — `isTrusted: true` at the page level.
- **Background multi-tab.** Attaching never raises a tab in headed browsers — the agent works background tabs while the user keeps theirs; every tool takes `tab:<targetId>` for parallel per-tab operation (indices, cursor and executor state are per-tab). Headless activates on attach (no trusted input for background targets there); `bringToFront` is an explicit opt-in.
- **State-after-every-action.** Each mutating tool returns the fresh snapshot diff + new network entries — the agent closes decide→act→see in one round-trip.
- **Humanize as a dial.** `ghost` (curves + dwell + cadence typing with typos) / `natural` (curves + dwell, bulk typing) / `fast` (teleport + insertText). Per-action override.
- **Protocol adapters.** `packages/core` is the only CDP-aware package; a WebDriver BiDi adapter (Firefox/Safari) and a WebMCP passthrough can slot in without touching tools or humanize.
- **Boundaries are zod.** Discovery payloads, command results, tool inputs, CLI args — parsed at the edge, typed inside.

## Threading & lifecycle

- Single Node event loop; one WebSocket per browser; session-scoped commands via `Target.attachToTarget(flatten)`.
- Requests correlate by monotonic id; every call has a timeout (default 30s) that clears its pending entry.
- Socket close (browser exit, network drop) rejects all pending calls with `SOCKET_CLOSED` — no hung awaits.
- The executor re-installs itself on new documents via `Page.addScriptToEvaluateOnNewDocument`; snapshot failures after navigation trigger one reinstall-and-retry.
