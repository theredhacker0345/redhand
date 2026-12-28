# redhand-mcp

![redhand in action](https://github.com/theredhacker0345/redhand/raw/main/docs/redhand-promo.gif)

The agent's hand inside your browser — production-operator-grade browser control for AI agents via raw CDP + MCP. Your real browser, your sessions, humanized input.

```
┌─────────────────┐      MCP (stdio)        ┌──────────────────┐   CDP/bridge   ┌──────────────────┐
│  AI agent        │ ◄────────────────────► │  redhand server   │ ◄────────────► │  YOUR browser     │
│  Claude/Cursor/  │                         │  20 operator      │                │  (real profile,   │
│  ZCode/script    │                         │  tools            │                │   your sessions)  │
└─────────────────┘                          └──────────────────┘                └──────────────────┘
```

## Why redhand

- **Your real browser** — the agent operates the browser you already use, with your logged-in sessions. No disposable instances, no re-login, no profile sync.
- **No relaunch** — the companion bridge extension attaches to your browser **while it's already running**. No `--remote-debugging-port`, ever.
- **Trusted input** — every click/keystroke is dispatched through real browser input APIs (`isTrusted: true`). Not synthetic JS events a site can fingerprint.
- **Humanized** — Bezier mouse curves, dwell, cadence typing (optional typo-and-correct in `ghost` mode), so automation doesn't move like a bot.
- **Element-index operator loop** — `browser_snapshot` returns numbered interactive elements; `browser_click(3)` returns the post-click state. One round-trip per decide→act→see.
- **Shadow DOM + same-origin iframe piercing** — discovery indexes elements inside open *and closed* shadow roots and same-origin iframes, with composed viewport coordinates.
- **Secret redaction** — credential values never reach the agent's context. It can type into a password field; it can't read one. Screenshots mask credential fields; network capture scrubs credential query params.
- **Works on background tabs** — the operated tab never needs focus.

## Quickstart

```bash
npx redhand-mcp
```

That is the whole install when Node ≥ 22 is present — nothing else to download. The [GitHub release](https://github.com/theredhacker0345/redhand/releases/latest) binaries exist only for machines without Node.

Add to your MCP client config (Claude Desktop / Cursor / ZCode / Codex):

```json
{
  "mcpServers": {
    "redhand": { "command": "npx", "args": ["redhand-mcp"] }
  }
}
```

The server starts instantly with no browser attached; the browser connects lazily on the first tool call.

### Bridge setup (attach your running browser)

1. Run `npx redhand-mcp` — it prints the hub URL and a **pairing token** on separate lines (the token never appears inside a URL; the hub authenticates both peers with a per-connection HMAC challenge).
2. Load the bridge once — **a human step; an AI agent cannot install extensions, but it will walk you through it**: `chrome://extensions` → Developer mode → **Load unpacked** → the `bridge/` directory from the [repo](https://github.com/theredhacker0345/redhand), or unpack the `redhand-bridge-<version>.zip` from the [release](https://github.com/theredhacker0345/redhand/releases/latest) and select that folder.
3. Click the redhand-bridge icon, paste the pairing token, **Save & connect**. After the first pairing it maintains itself (alarm-driven reconnect).

The hub binds `127.0.0.1` only and closes any connection that cannot prove the token. No debug-port relaunch, no native messaging, no per-OS host registration.

### Alternatives

- Browser already launched with `--remote-debugging-port` → set `REDHAND_MODE=cdp` and connect directly (note: that port is unauthenticated — any local process can use it; prefer the bridge).
- `redhand setup` (from the CLI package) creates a desktop launcher for your real profile.

## Tools (25)

`browser_snapshot` · `browser_click` · `browser_type` · `browser_press` (modifier combos: `ctrl+a`, `ctrl+shift+t`, `f5`) · `browser_scroll` · `browser_select` · `browser_hover` · `browser_evaluate` · `browser_screenshot` (clip + highlight) · `browser_wait_settled` · `browser_network` · `browser_extract` (tables → header-keyed JSON) · `browser_fill` (many fields, one call) · `browser_await` (semantic condition waits) · `browser_console` · `browser_downloads` · `browser_navigate` (trusted CDP navigation) · `browser_tabs` · `browser_create_tab` (opens in the background) · `browser_switch_tab` · `browser_downloads_policy` (silent downloads, no dialogs) · `browser_download_wait` (blocks for the absolute file path) · `browser_drag` (HTML5 DnD + legacy handlers) · `browser_act` (act by visible text) · `browser_upload` (real files into file inputs) · `browser_print_pdf` (page → PDF, absolute path) — `browser_setup` reports attach state and the next step — and `browser_click` takes button/count/hold variants

Every action returns the fresh snapshot diff + url/title + the network requests it fired — the agent sees the state *after* its action, in one round-trip.

### The humanize dial

| Mode | Behavior |
|---|---|
| `ghost` | Full curves, dwell, cadence typing with typo-and-correct |
| `natural` (default) | Curves + dwell, fast typing |
| `fast` | Teleport + bulk insertText (your own admin panels) |

## Agents: install the operator skill

Load [`skills/redhand/SKILL.md`](https://github.com/theredhacker0345/redhand/tree/main/skills/redhand) into your agent's skill directory — the operating loop, index rules, humanize selection, error recovery, first-time pairing guidance, and security discipline.

No skill loader? The server also ships these instructions to every MCP client at connect time, and you can paste the same contract into any agent's system prompt:

```text
When browser automation is needed, use the redhand tools (browser_*). Do not reach for other browser automation (Playwright/Puppeteer scripts, desktop screenshots) — redhand is already attached to the user's real browser.

Operating loop:
1. browser_snapshot → numbered elements with text, roles and rects.
2. Act by number: browser_click / browser_type / browser_press / browser_select / browser_upload.
3. Every acting tool returns the post-action state — act again from that; take a fresh browser_snapshot only when you need full detail (pass diffOnly:true for a cheap diff).

Shortcuts:
- browser_act resolves a control by its visible text and acts in one call ("Sign in", "Email").
- browser_fill sets many form fields in one call — never type fields one by one.
- browser_await waits for a page condition instead of guessing with sleeps.

Multiple tabs:
- browser_tabs lists tabs with target ids; pass tab:<targetId> to ANY tool to operate that tab in the background — the user's focused tab is never disturbed.
- browser_navigate / browser_create_tab move and open pages as trusted navigations (a new tab opens in the background). browser_switch_tab only changes the default tab and never raises it unless bringToFront is set.

Rules:
- Indices go stale after navigation or DOM changes. When a tool says "take a new snapshot", re-snapshot — never retry a stale index.
- Credential-field values are redacted in snapshots. Type into them normally; never try to read them.
- This is the user's real browser. Confirm before purchases, deletions, emails and anything irreversible.
```

## Security model

- Loopback-only WebSocket hub; peers authenticate with a per-connection HMAC challenge over the pairing token — the token never rides a URL. The token is printed once to stderr for pairing; treat MCP client logs as sensitive.
- Snapshot values of credential fields are redacted (`[REDACTED credential field]`); screenshots mask credential fields and secret-shaped rendered text; network capture scrubs credential query params.
- The on-page banner, cursor and cross-tab toast always tell you (and the page) when the agent is operating a tab, and which one.
- Pages that tamper with the executor surface typed `TAMPERING` errors instead of silent mis-clicks.
- Browser-level download capture sees every download in the browser while attached — including ones the human starts by hand. The silent download policy is opt-in, browser-wide and user-visible by design, restored on detach and on process shutdown; details in [docs/security.md](https://github.com/theredhacker0345/redhand/blob/main/docs/security.md).

## Benchmarks

Element snapshot p50 ≈ 32 ms on a 570-element pierced fixture · evaluate ~6 ms · humanized clicks 460–1118 ms (deliberately — that is the anti-detection feature). Full receipts: [docs/benchmarks.md](https://github.com/theredhacker0345/redhand/blob/main/docs/benchmarks.md) · [docs/comparison.md](https://github.com/theredhacker0345/redhand/blob/main/docs/comparison.md)

## License

[BSL 1.1](https://github.com/theredhacker0345/redhand/blob/main/LICENSE) — free for individuals and non-commercial use; commercial licensing: ubaid0345@proton.me
