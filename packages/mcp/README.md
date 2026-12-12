# redhand-mcp

The agent's hand inside your browser — Manus-grade browser control for AI agents via raw CDP + MCP. Your real browser, your sessions, humanized input.

```
┌─────────────────┐      MCP (stdio)        ┌──────────────────┐   CDP/bridge   ┌──────────────────┐
│  AI agent        │ ◄────────────────────► │  redhand server   │ ◄────────────► │  YOUR browser     │
│  Claude/Cursor/  │                         │  13 operator      │                │  (real profile,   │
│  ZCode/script    │                         │  tools            │                │   your sessions)  │
└─────────────────┘                          └──────────────────┘                └──────────────────┘
```

## Why redhand

- **Your real browser** — the agent operates the browser you already use, with your logged-in sessions. No disposable instances, no re-login, no profile sync.
- **No relaunch** — the companion bridge extension attaches to your browser **while it's already running**. No `--remote-debugging-port`, ever.
- **Trusted input** — every click/keystroke is dispatched through real browser input APIs (`isTrusted: true`). Not synthetic JS events a site can fingerprint.
- **Humanized** — Bezier mouse curves, dwell, cadence typing (optional typo-and-correct in `ghost` mode), so automation doesn't move like a bot.
- **Element-index operator loop** — `browser_snapshot` returns numbered interactive elements; `browser_click(3)` returns the post-click state. One round-trip per decide→act→see.
- **Secret redaction** — credential values never reach the agent's context. It can type into a password field; it can't read one.
- **Works on background tabs** — the operated tab never needs focus.

## Quickstart

```bash
npx redhand-mcp
```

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

1. Run `npx redhand-mcp` — it prints the hub URL and a **pairing token**.
2. Load the bridge once: `chrome://extensions` → Developer mode → **Load unpacked** → the `bridge/` directory from the [repo](https://github.com/theredhacker0345/redhand).
3. Click the redhand-bridge icon, paste the pairing token, **Save & connect**.

The hub binds `127.0.0.1` only and rejects any connection without the token. No debug-port relaunch, no native messaging, no per-OS host registration.

### Alternatives

- Browser already launched with `--remote-debugging-port` → set `REDHAND_MODE=cdp` and connect directly.
- `redhand setup` (from the CLI package) creates a desktop launcher for your real profile.

## Tools (13)

`browser_snapshot` · `browser_click` · `browser_type` · `browser_press` (modifier combos: `ctrl+a`, `ctrl+shift+t`) · `browser_scroll` · `browser_select` · `browser_hover` · `browser_evaluate` · `browser_screenshot` · `browser_wait_settled` · `browser_tabs` · `browser_navigate` · `browser_humanize`

Every action returns the fresh snapshot diff + url/title — the agent sees the state *after* its action, in one round-trip.

### The humanize dial

| Mode | Behavior |
|---|---|
| `ghost` | Full curves, dwell, cadence typing with typo-and-correct |
| `natural` (default) | Curves + dwell, fast typing |
| `fast` | Teleport + bulk insertText (your own admin panels) |

## Agents: install the operator skill

Load [`skills/redhand/SKILL.md`](https://github.com/theredhacker0345/redhand/tree/main/skills/redhand) into your agent's skill directory — the operating loop, index rules, humanize selection, error recovery, and security discipline.

## Security model

- Loopback-only WebSocket hub, token-gated; the pairing token never leaves your machine.
- Snapshot values of credential fields are redacted (`[REDACTED credential field]`); screenshots mask them; network capture scrubs credential query params.
- The on-page banner always tells you (and the page) when the agent is operating a tab, and which one.

## Benchmarks

Snapshot ~69ms · evaluate ~6ms · humanized clicks 460–1118ms. Full receipts and competitor comparison: [docs/benchmarks.md](https://github.com/theredhacker0345/redhand/blob/main/docs/benchmarks.md) · [docs/comparison.md](https://github.com/theredhacker0345/redhand/blob/main/docs/comparison.md)

## License

[BSL 1.1](https://github.com/theredhacker0345/redhand/blob/main/LICENSE) — free for individuals and non-commercial use; commercial licensing: ubaid0345@proton.me
