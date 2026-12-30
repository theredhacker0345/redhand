<p align="center">
  <img src="docs/icon.png" width="110" alt="redhand — the agent's hand inside your browser">
</p>

<h1 align="center">redhand</h1>

<p align="center"><strong>The agent's hand inside your browser.</strong><br>
Production-operator-grade browser control for AI agents — over <em>your</em> real browser,<br>
with <em>your</em> sessions and <em>your</em> fingerprint, through MCP.</p>

<p align="center">
  <a href="https://github.com/theredhacker0345/redhand/actions/workflows/ci.yml"><img src="https://github.com/theredhacker0345/redhand/actions/workflows/ci.yml/badge.svg" alt="ci"></a>
  <img src="https://img.shields.io/badge/release-v4.5.0-FF3B4E" alt="release">
  <a href="https://www.npmjs.com/package/redhand-mcp"><img src="https://img.shields.io/npm/v/redhand-mcp?color=FF3B4E&label=npm" alt="npm"></a>
  <img src="https://img.shields.io/npm/dt/redhand-mcp?color=FF3B4E&label=downloads" alt="downloads">
  <a href="https://glama.ai/mcp/servers/theredhacker0345/redhand"><img src="https://glama.ai/mcp/servers/theredhacker0345/redhand/badges/score.svg" alt="MCP server"></a>
  <img src="https://img.shields.io/badge/license-BSL_1.1--(Apache_2.0_after_2030)-8B93A5" alt="license">
</p>

<p align="center">
  <img src="docs/redhand-promo.gif" alt="redhand in action — ghost typing with typo-correction, click ripple, visibility banner" width="720">
</p>

<p align="center"><strong>32 ms</strong> element snapshots · <strong>27</strong> operator tools · <strong>3</strong> runtime dependencies · <strong>zero</strong> telemetry<br>
<sub>The full-quality cut lives at <a href="docs/redhand-promo.mp4">docs/redhand-promo.mp4</a>.</sub></p>

---

<div align="center">

**The whole loop. One round-trip.**

```
browser_snapshot()
  → 1 <button> "Sign in"      2 <input type="email">      3 <input type="password"> [REDACTED]
       │
       ▼
browser_type(2, "you@x.com")   browser_type(3, "••••••")   browser_click(1)
       │
       ▼
== STATE AFTER ==   diff: +14 added, -1 removed   == NETWORK (3 new requests) ==
```

</div>

> **AI agents:** the operator manual lives at [`skills/redhand/SKILL.md`](skills/redhand/SKILL.md) — the loop, index rules, humanize selection, pairing walkthrough, and the security discipline. Load it before driving.

---

## Contents

[What is redhand?](#what-is-redhand) · [How it works](#how-it-works) · [Install](#install) · [Bridge setup](#bridge-setup) · [The 27 tools](#the-27-tools) · [What it's for](#what-its-for) · [Why it's different](#why-its-different) · [OperatorBench](#operatorbench) · [Performance](#performance) · [For AI agents](#for-ai-agents) · [Security model](#security-model) · [Architecture & roadmap](#architecture--roadmap) · [License](#license) · [Release history](#release-history)

---

## What is redhand?

redhand is a **local tool + MCP server** that lets AI agents operate a real browser with production-operator precision:

| | |
|---|---|
| **Element-index addressing, not vision.** | The agent reads an indexed list of interactive elements and acts by index — no screenshot → coordinate → miss loops. |
| **Your real browser.** | Not a disposable automation instance. Your profile, your cookies, your logged-in sessions, your genuine TLS/fingerprint. |
| **Raw CDP, no middlemen.** | redhand speaks the Chrome DevTools Protocol directly — the same protocol Chrome DevTools itself uses, with zero automation-framework abstraction in between. |
| **Humanized input.** | Mouse curves with acceleration/deceleration, dwell before clicks, overshoot-and-correct, cadence typing — because automation that moves like a robot gets treated like one. |

The engine implements operator patterns proven in production — element-index addressing, trusted input dispatch, state-after-every-action loops — with the precision layer (element discovery, overlap pruning, live-rect targeting) built and tuned by us, in our own code.

---

## How it works

```mermaid
flowchart LR
    A["AI agent<br/>Claude · Cursor · any MCP client"] -->|MCP stdio| B["redhand-mcp<br/>27 operator tools"]
    B --> H["@redhand/humanize<br/>curves · dwell · cadence"]
    B --> C["@redhand/core<br/>CDP client + element index"]
    B --> X["@redhand/executor<br/>in-page engine, zero deps"]
    C -->|"CDP over WebSocket"| E["YOUR browser<br/>real profile · real sessions"]
    F["redhand-bridge<br/>MV3 extension · chrome.debugger"] -.->|"loopback WS · HMAC pairing"| C
    E --- F
```

Three ways to attach — all three feed the same `BrowserSession`, so the MCP surface never changes:

| Mode | How | Relaunch needed? |
|---|---|---|
| **Companion bridge** (default) | The `redhand-bridge` MV3 extension (loaded once) talks `chrome.debugger` → token-gated loopback WebSocket → redhand. HMAC challenge-response pairing; works the same on Windows/macOS/Linux. Attach to your browser **while it's already running**. | ❌ none |
| **Debug-port attach** | Browser already launched with `--remote-debugging-port` → `redhand attach` connects. | ❌ if the port is open |
| **Launcher** | `redhand setup` creates a desktop shortcut that starts your real profile CDP-ready. | ✅ once, by design |

---

## Install

```bash
# MCP clients (Claude Desktop / Cursor / ZCode / Codex):
npx redhand-mcp

# or a standalone binary — no Node required:
redhand-mcp.exe serve

# one-time setup: pick browser + profile, create launcher, load the bridge extension
redhand setup
```

> **Downloading the binaries is not a must.** With Node ≥ 22 installed, `npx redhand-mcp` is the whole install — npm fetches and runs it in one step. The release binaries exist only for machines without Node. The one thing no package manager can do for you: the browser extension (step 2 below) — Chrome requires a human to load it, once.

### Add redhand to your MCP client

[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-0078D4?logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522redhand%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522redhand-mcp%2522%255D%257D)
[![Install in Cursor](https://img.shields.io/badge/Install_in-Cursor-000000?logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=redhand&config=eyJjb21tYW5kIjoibnB4IHJlZGhhbmQtbWNwIn0%3D)

**Claude Desktop / any client — standard config:**

```json
{
  "mcpServers": {
    "redhand": { "command": "npx", "args": ["redhand-mcp"] }
  }
}
```

**Claude Code:**

```bash
claude mcp add redhand -- npx redhand-mcp
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.redhand]
command = "npx"
args = ["redhand-mcp"]
```

The server starts instantly with no browser attached; the browser connects lazily on the first tool call.

### Bridge setup (attach to your already-running browser)

1. Run `npx redhand-mcp` — it prints the hub URL and a **pairing token** (on separate lines — the token never appears inside any URL).
2. Load the bridge once — **a human step; an AI agent cannot install extensions, but it can walk you through it**: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `bridge/` folder from this repo — or unpack the `redhand-bridge-<version>.zip` from the [GitHub release](https://github.com/theredhacker0345/redhand/releases/latest) anywhere and select that folder. (The npm package ships the server only.)
3. Click the redhand-bridge icon, paste the pairing token (and, if your network blocks loopback WebSockets — VPN kill-switches do — set the **Hub host** to the machine's LAN IP and the **Hub port** if you changed `REDHAND_BRIDGE_PORT`), **Save & connect**.
4. Done — the extension relays `chrome.debugger` to redhand over the hub. After the first pairing it maintains itself: a one-minute alarm wakes the extension worker and re-attaches it, so an idle gap never costs you a re-pairing.

The hub binds `127.0.0.1` only and closes any connection that cannot prove the token.

### Environment variables

| Variable | Default | What it does |
|---|---|---|
| `REDHAND_MODE` | `bridge` | `cdp` skips the bridge hub entirely and attaches straight to a debug port — for browsers already launched with `--remote-debugging-port`. |
| `REDHAND_CDP_PORT` | `9222` | Debug port to discover in `cdp` mode. |
| `REDHAND_CDP_HOST` | `127.0.0.1` | Host the CDP HTTP server is bound to. **Some Windows Chromium builds bind the debug port to the LAN interface instead of loopback** (observed live on Brave 159 / Windows 11) — set this to that interface's address and discovery works. |
| `REDHAND_BRIDGE_PORT` | `9223` | Port for the bridge hub (bridge mode). |
| `REDHAND_BRIDGE_HOST` | `127.0.0.1` | Host the hub binds. Some VPN kill-switches block loopback WebSockets — bind the machine's LAN IP and set the same Hub host in the extension popup. |
| `REDHAND_BRIDGE_TOKEN` | generated | Pin the bridge pairing token instead of the per-run random one. |

Agent-side, the tools are self-explanatory:

```
browser_snapshot()          →  1 <button class="cta"> "Sign in"  (312,48,120,36)
                               2 <input type="email" placeholder="you@x.com"> (…)
                               3 <input type="password"> (…)
browser_type(2, "me@x.com")
browser_type(3, "••••••", humanize="ghost")
browser_click(1)            →  returns post-click state (URL changed, new elements 1-14)
```

## For AI agents: install the operator skill

Agents drive redhand best with the operating discipline loaded — the loop,
index rules, humanize selection, error recovery, and the security lines that
keep you out of trouble:

```bash
# Claude Code / ZCode-style skill directories:
cp skills/redhand/SKILL.md ~/.zcode/skills/redhand/SKILL.md
```

The skill is short, opinionated, and exists for one reason: agents that follow
it are precise and safe; agents that don't guess.

No skill loader? When driven over MCP, the server ships its operating contract
to the client at connect time, and you can paste the same contract into any
agent's system prompt:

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

---

## The 27 tools

| Group | Tools |
|---|---|
| **See** | `browser_snapshot` (indexed, pierced incl. in-process cross-origin frames, redacted; `diffOnly` mode) · `browser_screenshot` (clip + highlight, secrets masked) · `browser_print_pdf` (page → PDF, absolute path back) · `browser_console` · `browser_network` · `browser_downloads` (absolute file path on completion) · `browser_downloads_policy` (opt-in, browser-wide) |
| **Act** | `browser_click` (variants: right/middle button, double/triple, press-and-hold) · `browser_drag` (HTML5 DnD + legacy handlers, humanized path) · `browser_type` · `browser_press` (combos: `ctrl+shift+t`, `f5`) · `browser_scroll` (humanized wheel plan) · `browser_select` · `browser_hover` · `browser_fill` (many fields, one call) · `browser_act` (act by visible text — fuzzy resolve, honest ambiguity) · `browser_upload` (real files into `<input type=file>`, frames included) |
| **Wait** | `browser_wait_settled` (mutation-quiet) · `browser_await` (text / selector count / URL — typed TIMEOUT) · `browser_download_wait` (download → absolute path) |
| **Operate** | `browser_evaluate` · `browser_extract` (tables → header-keyed JSON, cards → field maps) · `browser_navigate` (trusted CDP navigation) · `browser_tabs` · `browser_create_tab` (opens in the background) · `browser_switch_tab` (default target; never raises the tab unless `bringToFront`) |

**Multi-tab without stealing focus:** every page tool accepts `tab:<targetId>` — the agent can hold and interleave several tabs at once (per-tab element indices, cursor and executor state), and all attaching happens in the background: the user keeps using their own tab while the agent works in others. Headless browsers are the one exception (background tabs cannot take trusted input there, so they activate — which is what benchmarks need).

**State-after-every-action:** every mutating tool returns the fresh snapshot diff and the network requests it fired — the agent closes decide → act → see in one round-trip. Errors are typed and specific (`NOT_ATTACHED`, `TAMPERING`, `VALIDATION`, `TIMEOUT`), each with a documented recovery path.

### The humanize dial

| Mode | Behavior | When |
|---|---|---|
| `ghost` | Full curves, dwell, cadence typing with typo-and-correct | Watched surfaces, strict anti-bot sites |
| `natural` (default) | Curves + dwell, fast typing | General browsing and testing |
| `fast` | Teleport + bulk insert | The operator's own admin panels |

---

## What it's for

redhand is a general-purpose browser operator — anywhere an agent needs **speed, accuracy, and a real session**:

- **Repetitive browser work** — the daily form, the dashboard check, the report download. The agent does it in seconds, zero typos, zero missed fields, while you do something else.
- **Speed-and-accuracy-critical flows** — 40-field forms, multi-step verification, comparing ten tabs, extracting structured data from behind logins.
- **Security research** — drive a logged-in session behind auth, capture the network traffic your actions fire, probe surfaces on authorized targets. The niche it was born for.
- **Testing your own apps** — QA loops with real sessions, real state, screenshots at every step.
- **Playing browser games** — yes, really. DOM-based games are fully operable; canvas games through `evaluate` + dispatched input.

**What redhand deliberately is:** ✅ local-only (nothing leaves your machine) · ✅ transparent (the browser shows its debugging banner — we make being driven precise, not hidden) · ✅ minimal-dependency (~3 runtime deps; the in-page executor is one zero-dep file).

**What redhand deliberately is not:** ❌ not a cloud service · ❌ not a fingerprint-spoofing browser (we fight detection on the **behavior** layer, not the environment) · ❌ not an anti-bot-evasion product — the honest claim is that your own automation on your own accounts won't behave like a bot, not that it defeats the hardest anti-bot stacks.

---

## Why it's different

| Capability | redhand | Playwright MCP | Browser MCP | stealth-browser-mcp | browser-use | ghost-cursor |
|---|---|---|---|---|---|---|
| Your real browser + sessions | ✅ | via extension | ✅ via extension | ✅ | 🟡 fresh/cloud | ❌ |
| No extension required (launcher mode) | ✅ | ❌ | ❌ | ✅ | ✅ | ✅ |
| Attach to running browser | ✅ bridge | ✅ (extension) | ✅ | 🟡 | ❌ | ❌ |
| Element-index precision API | ✅ core | 🟡 a11y refs | 🟡 basic | 🟡 | ✅ | ❌ |
| Shadow DOM + same-origin iframe piercing | ✅ open + closed roots | 🟡 aria tree covers most | ❌ | ❌ | 🟡 | ❌ |
| Structured extraction (tables → JSON rows) | ✅ | 🟡 evaluate JS yourself | ❌ | ❌ | 🟡 | ❌ |
| State-after every action | ✅ | ❌ | ❌ | ❌ | 🟡 | ❌ |
| Humanized mouse + typing | ✅ first-class dial | ❌ | ❌ | ❌ | ❌ | 🟡 mouse only |
| Network + console + download capture | ✅ scrubbed | 🟡 network | ❌ | 🟡 network | 🟡 | ❌ |
| Security-research workflow as a first-class use case | ✅ | ❌ | ❌ | 🟡 scraping | ❌ | ❌ |

Full receipts: [`docs/comparison.md`](docs/comparison.md).

---

## OperatorBench

**Scored on OperatorBench** — the fixed exam for browser-operating tools,
living in its own repo on purpose: [operatorbench](https://github.com/theredhacker0345/operatorbench)
— 18 server-truth-verified tasks with per-run nonces, an open adapter
contract, and a public results directory. redhand takes the same exam as
everyone else. Current redhand score: **18/18** — a perfect run on the v0.4.0 harness (redhand 4.3.0+; the scorecard lives in the OperatorBench results directory).

## Performance

Measured, not marketed — methodology and honest caveats in [`docs/benchmarks.md`](docs/benchmarks.md):

| Operation | Latency |
|---|---|
| **Element snapshot** (570-element pierced fixture, full production path) | **p50 ≈ 32 ms** · p95 ≈ 41–71 ms |
| **JS evaluate** roundtrip | **≈ 6 ms** |
| **Click, natural** (humanized curve + dwell) | 1.1 s — deliberately: that IS the anti-detection feature |
| **Click, fast** (teleport) | 460 ms |

---

## Security model

- **HMAC pairing** — the hub challenges every connection with a per-connection nonce; peers answer `HMAC-SHA256(nonce, token)`, verified timing-safe. The token never appears in any URL; a captured log or connection cannot replay it.
- **The bridge extension holds only `debugger` + `storage` + `tabs` + `alarms`** — no native messaging, no per-OS host registration, no cookies permission, no storage of page data.
- **Launcher-mode warning:** `redhand setup`'s shortcut starts your real profile with `--remote-debugging-port` — CDP has **no authentication**, so while that browser runs, any local process can attach and drive it. Prefer the bridge; close the launcher browser when done.
- **Secret redaction end to end** — snapshots redact credential values (labels stay, so the agent can type but not read), screenshots mask credential fields and secret-shaped rendered text, network capture scrubs credential query params, evaluate results are scanned for secret-shaped values.
- **Tamper protection** — pages that lock/poison the executor, reassign element indices mid-operation, or flood the candidate set surface typed `TAMPERING` errors instead of silent mis-clicks.
- **Downloads are browser-wide truth** — the browser-level channel sees every download while attached (the human's own included), the silent download policy is opt-in and restored on detach/shutdown, and filenames are treated as untrusted page data. Details: [docs/security.md](docs/security.md).
- **Visibility is non-negotiable** — the operating banner, the red cursor tracing the agent's path, the cross-tab toast. You always know what's being driven and where.
- Found a security issue? Email **ubaid0345@proton.me** — 90 days before public disclosure. Please don't open a public issue for exploitable bugs.

---

## Architecture & roadmap

```
redhand/
├── packages/
│   ├── core/          # CDP client (raw WebSocket, own implementation) + index layer
│   ├── executor/      # in-page engine (TS → built to zero-dep JS, injected per page)
│   ├── humanize/      # curves, dwell, cadence typing, event hygiene
│   ├── mcp/           # MCP server (stdio + streamable HTTP) — 27 tools
│   └── cli/           # setup wizard, attach, serve
├── bridge/            # redhand-bridge companion extension (chrome.debugger → WS loopback)
├── skills/redhand/    # SKILL.md — the operating manual agents load
├── docs/              # architecture · comparison · security · benchmarks · build-order · test-plan
└── examples/          # snapshot-click · form-fill · bounty-recon · live scout · benchmarks
```

**Shipped:** everything above — the bridge attaches to your running browser with zero relaunch, verified end-to-end on live browsers.
**Phase 2:** WebDriver BiDi adapter (Firefox/Safari — the protocol layer is adapter-ready by design), WebMCP site-tools passthrough, recording → replay, HAR export.
**Maybe later:** Go/Rust rewrite of the daemon (the MCP contract hides the language; nothing locks in).

---

## License

**BSL 1.1 (modified)** — battle-tested against three independent adversarial reviews. In plain English:

- **Individuals: free, period.** One person running any number of agents on any number of machines, earning unlimited bounties — free, forever, as long as every operation is performed or personally directed by you, findings go out under your own identity and accounts, and nobody else operates the tool for your benefit. The "Individual Operation" rule is stated verbatim in the license so no future reading can tax a real solo hunter.
- **Solo client work is NOT covered** — paid pentest engagements, client testing, and employer-directed work are commercial, even when a natural person does the clicking. Attribution of use rules catch employer capture, contractor swarms, and agency laundering.
- **Organizations: free for internal security research** on owned/authorized systems — but results can't be sold or productized, entity bounty crews (LLCs, DAOs, shared pools) don't ride the individual grant, and "internal" stops at the legal-entity boundary.
- **Not free:** embedding/orchestrating in any offering (even via install scripts or free tiers), testing-as-a-service, paid training/certification/config-pack offerings premised on the work, reselling, attribution-washing, or license tampering. The anti-loophole clause: *the free grant follows the user and the offering, not the label of the activity.* Commercial inquiries: [ubaid0345@proton.me](mailto:ubaid0345@proton.me) — see [Commercial licensing](#commercial-licensing).
- **Lawful use only + automatic termination on breach**, trademark reservation, patent grant with retaliation, AS-IS disclaimer with liability cap, Karachi/Pakistan governing law.
- **Converts to Apache 2.0** at the Change Date (2030-11-21 for v0.1.0; each version carries its own).

The full binding text is in [`LICENSE`](LICENSE) — including Section 0, the definitions, and the anti-tamper/termination machinery.

---

## Commercial licensing

The BSL structure exists so the tool can stay **free for the people it was built for** — individuals, researchers, bounty hunters — while remaining **sustainable to maintain**. If redhand makes money inside your product or service, that's the line where it funds its own development.

### Who needs a commercial license

- **Product builders** — you're embedding, bundling, or orchestrating redhand inside something you offer to third parties (an agent platform, an RPA product, a QA tool, a browser-automation feature). Free tier or paid tier of *your* product doesn't matter — the embedding is the commercial use.
- **Service providers** — you're offering automated testing, scanning, or browser-automation capabilities to clients: pentest firms, automation agencies, MSPs, managed-testing platforms.
- **Client-facing operators** — you run redhand as part of paid engagements for clients, even if each individual operator holds their own free copy.

### Who doesn't

- Individuals doing personal security research or bug bounty work — **even when earning bounties** (see the Individual Operation rule in the License).
- Organizations doing **internal** security research on systems they own or are authorized to test — results stay in-house, nothing resold or productized.
- Anyone automating non-commercial workflows on their own systems.

If you're unsure which side you're on: **email and ask** — honest questions get straight answers, and nobody gets surprise-invoiced.

### What a commercial license gets you

- **Written certainty** — a signed license naming your entity, use case, and term. No reliance on fair-use arguments or goodwill.
- **Direct access to the author** — bugs you hit get fixed on best-effort priority, not the public queue.
- **Priority feature work** — the humanize profiles, redaction hints, and integrations you need.
- **Optional services** — custom integration builds, deployment help, and security review of your redhand setup, quoted separately.

### How it works

1. **Email** [ubaid0345@proton.me](mailto:ubaid0345@proton.me) with: your company, what you're building or running, scale (seats / volume / deployments), and timeline.
2. **Quote back** — usually within a couple of days, with a plain-terms license addendum (no 40-page negotiations for standard cases).
3. **Sign and ship** — you get a countersigned license; you're covered.

Licensing tiers are quote-based (single-project, team, and OEM/embedded structures exist) because the right shape depends on what you're building. Nothing is priced to punish honest use — the goal is that commercial beneficiaries fund the tool's future instead of riding on it.

### Why BSL and not open source?

Because "free forever for researchers" and "paid by commercial beneficiaries" is exactly what BSL 1.1 makes possible — and because every version **converts to Apache 2.0** four years after publication, no commercial buyer is ever buying something that could later be yanked into a stricter license. The deal is fixed and public: free where it should be, funded where it should be, open eventually, permanently.

---

## Release history

### v4.5.0
The self-updating-extension release — one click per update, no folder hunts:
- **The npm package now ships the bridge extension.** On every server boot the hub writes the current extension files into one stable folder () — the folder the user loaded once stays valid forever, so updating redhand on disk never invalidates the extension's home. Version-matched: files are replaced only when the packaged version differs.
- **The hub announces its version in the auth-ok handshake.** The extension stores it; when the server's version moves past the extension's, the popup shows an update card — "server 4.5.0, extension 4.4.0" — with a button that opens  so the one human step left is the reload icon on the redhand card. No folder navigation, no re-pairing (the token persists).
- **First install gets walked through.** browser_setup and the attach failure now say the extension files are already at the stable folder (version included) with the exact load steps — no zip hunting for npm installs. Binary-only installs honestly say to grab the release zip instead.
- The honest limit, unchanged: Chrome cannot auto-reload an unpacked extension by itself — the reload click is the floor. (A Chrome Web Store build would remove even that; deliberate trade-off, not taken yet.)

### v4.4.0
The onboarding release — agents stop dead-ending at attach:
- **Hub-port rescue.** Two MCP clients on one machine both spawning redhand used to mean the second server died at boot (bridge hub port taken) and the client showed a bare connection closed. Now: if another redhand instance holds the bridge hub, the new server probes for a CDP browser and attaches through it instead — the same browser the other instance may be driving is not required; any reachable CDP browser works. If nothing answers, the failure is a typed, specific error naming both facts (hub held, no CDP) and both fixes (close the other client, or set REDHAND_MODE=cdp with a launcher browser up).
- **Attach failure carries the fix.** When bridge pairing is pending, the attach error now contains the pairing token and the exact sentence to relay to the user — the agent relays it instead of the user digging through server logs. And when the extension never pairs but a CDP browser is reachable, attach falls back to CDP automatically instead of timing out.
- **browser_setup (27 tools)** — one call that reports attach mode, hub port, extension connection, and the next step; when unpaired it hands back the pairing token for the agent to relay. Wired as a no-attach tool so it works exactly when everything else is broken.
- **Instructions carry the decision tree** — the server instructions now say: operate via the browser_* tools; the CLI is setup/ops only; first call failing → browser_setup, never retry blind.

### v4.3.1
Security fix — screenshot masking parity (issue #2):
- **The pixel layer now hides what the text layer hides.** `maskSecrets` (the pass that draws mask overlays before `browser_screenshot` captures) walked only the top document and only a narrow tag list — sensitive inputs inside open OR CLOSED shadow roots, inputs inside same-origin iframe documents, and secret-shaped tokens rendered in `td`/`th`/`div`/`p`/`li`/`a` wrappers (dashboard API-key tables, toast banners) reached the PNG in cleartext while `browser_snapshot` redacted the same values. The masker now walks exactly what the snapshot walker can reach — every recorded shadow root (the `attachShadow` patch records closed roots too), every discovered same-origin frame document (frame offsets composed with the same math as `liveRect`), and the widened carrier list — under a global 2000-mask budget. Verified on a live reproduction: three secrets visible in the 4.3.0 screenshot, all masked in 4.3.1 with innocent text untouched.

### v4.3.0
The whole-page release — agents stop leaving pages behind:
- **In-process cross-origin frames pierce in** — snapshot, click and type now cross a genuinely cross-origin iframe boundary even when the browser keeps no out-of-process session for it: the driver creates a Chrome isolated world per frame (world name `redhand-frame-world`), installs the same zero-dep executor inside and merges the frame's elements into one snapshot with composed viewport coordinates. Act paths translate merged indices to the frame's own local registry (a latent OOPiF translation bug surfaced and fixed here too), and the piercing footer reports `in-process cross-origin frame(s)` honestly. Tools that cannot yet reach into that world (`browser_select`, `browser_upload`) refuse with a typed VALIDATION error naming the workaround instead of misfiring. Frame world handles are refreshed every snapshot and pruned when frames die.
- **Implicit ARIA roles annotate every element** — the executor annotates snapshots with implicit roles from tag/type semantics (inputs → textbox/checkbox/radio, buttons, links, select → combobox, and so on), explicit `role` attributes always win. Agent lookups by role (`role=checkbox`) now match un-annotated forms. Discovery is annotation-only: the indexing set is unchanged, and the renderer now emits `[role=...]` (the documented line format) so every consumer parses roles deterministically.
- **browser_print_pdf** — print the page to PDF (browser's print pipeline: headers/footers, paper size, page ranges), saved via the same download machinery as silent downloads; the absolute file path comes back. 26 tools.

### v4.2.0
The no-dialogs release — agents finally own the file lifecycle:
- **Silent downloads** — `browser_downloads_policy` opts the whole browser into saving every download to a folder with no Save-As dialog, even when Chrome is set to "ask where to save each file" (CDP `Browser.setDownloadBehavior` with `behavior: "allow"` overrides the prompt; verified live on Chromium 160). Until now such a download received every byte, then hung forever waiting for a dialog redhand cannot click, and was canceled. The policy is explicit and opt-in per session because it is browser-wide: the human's own downloads follow it too (they land in the folder with no dialog), and detach restores the user's own default. Over the bridge extension there is no browser-level channel, so the tools say so honestly instead of pretending. Default folder: `REDHAND_DOWNLOAD_DIR` env or `~/Downloads/redhand`.
- **The absolute path comes back** — `Browser.downloadProgress` carries `filePath` on completion (verified on Chromium 160), surfaced on `browser_downloads` and returned by the new `browser_download_wait` (blocks for a download that began after `since`; typed TIMEOUT on expiry; canceled downloads resolve so a blocked save is visible instead of silent). The full loop is now agent-driveable: policy → trigger the download → wait → `browser_upload` with the returned path.
- **Pointer completion** — `browser_click` grows the variants agents kept hand-rolling around: `button` right/middle (right opens custom context menus that then appear in the snapshot; middle opens links in a background tab — the natural pairing with per-call multi-tab: middle-click three results, operate each via `tab:<targetId>`, the user's tab never moves), `count` for real double/triple clicks, and `holdMs` for press-and-hold UIs. And the last missing pointer interaction ships: `browser_drag` — element → element or coordinates, pressed-mouse input along a graded stepped path (Chrome's drag controller needs graded movement — a single jump starts nothing), driving the browser's own native dragstart/dragover/drop pipeline for HTML5 `draggable` lists and legacy mouse handlers alike. Variant clicks and drags are trusted-input only and say so honestly in occluded tabs. 25 tools.

<details>
<summary><strong>v4.0.x — the hardening line</strong></summary>

### v4.1.0
The multi-tab release — agents stop stealing the browser and start sharing it:
- **Background operation (no focus stealing)** — attaching and switching no longer brings the tab to front in headed browsers: the agent snapshots, clicks and types into background tabs while the user keeps using their own tab, undisturbed. Headless browsers still activate on attach (background tabs cannot take trusted input there — that behavior is what 4.0.4 fixed), and `browser_switch_tab` takes an explicit `bringToFront` opt-in for when the operator does want the tab raised. Stalled trusted input on occluded tabs still falls back to the DOM-level path and says so.
- **Per-call multi-tab** — every page tool accepts `tab:<targetId>` (from `browser_tabs`): one agent can hold and interleave several tabs — each tab keeps its own element indices, cursor and executor state — without ever switching the default. Element indices are per-tab, so a stale index on tab A says nothing about tab B.
- **`browser_navigate` + `browser_create_tab`** — trusted CDP navigation and tab creation were session methods with no tool surface; agents could not open a page or a new tab except by evaluate hacks. `browser_create_tab` opens the new tab in the background in headed browsers.
- **Agent onboarding** — the server now ships its operating manual in the MCP `initialize` response (the snapshot → act-by-index loop, state-after economics, the act/fill/await shortcuts, multi-tab, and the two rules agents most often get wrong: never retry a stale index — re-snapshot; credential values are redacted — type into them, don't read them). `browser_snapshot`'s description now opens loop-first ("call this first, after any navigation, and whenever an index stops resolving"), and both READMEs carry a copy-paste agent contract for harnesses without a skill loader.

### v4.0.4
Bugfix release — two capability gaps found by OperatorBench (the fixed, deterministic browser-operator benchmark; both fixes took the score from 15/18 to 17/18):
- **Operable tab switching** — headless browsers never dispatch real input (mouse, wheel) to a background target, so `browser_scroll`/`browser_click`/`browser_type` on a tab reached via `browser_switch_tab` timed out after 8s. Attaching now activates the target; the tool docs say the attached tab is brought to front.
- **Stable in-frame clicks** — the executor's `liveRect` composed coordinates from snapshot-time frame offsets; after `scrollIntoView` shifted a frame's scroll, clicks landed tens of pixels off target on nested-frame pages. The frame offset chain is now recomputed live at call time through the pierced frame owners (fallback to the snapshot-time offset when a link can't be resolved).

### v4.0.3
Feature release — the loop gets bigger and safer:
- **Cross-origin iframe piercing (OOPiF)** — every cross-origin frame gets its own CDP session (recursively, nested frames included); snapshots merge into one indexed view with composed coordinates; clicks/type/press ride top-level trusted input. Debug-port attach; the bridge keeps same-origin behavior and says so honestly.
- **`browser_upload`** — real files into `<input type=file>` via `DOM.setFileInputFiles` (browser reads them from disk), checksum-verified server-side in OperatorBench; frames included.
- **`browser_act`** — one-call act by visible text: fuzzy resolve (exact → aria → prefix → substring → placeholder), honest ambiguity (lists all tied candidates instead of guessing).
- **Persistent pairing token** — the bridge hub stores its token in `~/.redhand/pairing-token` (0600); the extension pairs once, restarts cost nothing.
- **Humanized scroll + session persona** — variable wheel bursts with pauses instead of machine-perfect jumps; one consistent typing tempo/dwell/flamboyance profile per session.
- **`browser_snapshot({diffOnly})`** — incremental output for long sessions.
- 18 → **20 tools**. Dockerfile/Glama: installs the pinned release from npm (pnpm deploy is incompatible with pnpm ≥ 10). the npm package README was its own stale file (wrong tool count, missing the new tools, the GIF, and the pairing story) — rewritten, and published so npmjs.com shows the current truth. No code changes beyond the version bump.

### v4.0.1

Docs and distribution polish — no code changes beyond the version bump.

- **The promo renders as a GIF.** GitHub shows committed mp4s referenced with image syntax as broken frames (video players only exist for uploaded clips); the README now ships `docs/redhand-promo.gif` with a link to the full 720p mp4.
- **The bridge extension is packaged**: the release uploads `redhand-bridge-<version>.zip` (manifest, popup, icons, compiled worker) — the npm package ships the server only, and the README no longer claims otherwise.
- **Pairing guidance for agents**: SKILL.md gains a first-time pairing section — the agent asks the user and walks them through the human-only extension load, then points the user at the operator manual.
- **Quickstart clarity**: binaries are explicitly optional when Node is present.

### v4.0.0

The hardening release — every fix below shipped with its own tests.

- **Pairing is now challenge-response.** The hub sends a per-connection nonce; the extension and the agent answer `HMAC-SHA256(nonce, token)`, verified timing-safe. The pairing token **never appears in any URL** — a captured connection cannot be replayed, and a wrong or missing HMAC answer closes with 4401 (an unanswered handshake times out). The token is printed once to stderr for the popup; treat MCP client logs as sensitive. The extension computes the HMAC with WebCrypto; the agent rides a new generic `CdpClient` connection prelude (buffered frames replay after the handshake; `connect()` resolves only once it settles).
- **The pairing token is generated from `crypto.randomBytes`**, not `Math.random`.
- **Extension hardening:** the hub port is configurable in the popup (matches `REDHAND_BRIDGE_PORT` instead of being hardcoded to 9223), and a saved host/port change reconnects immediately.
- **First attach targets the ACTIVE tab.** The bridge reports which tab is focused; `ensureAttached()` prefers it instead of grabbing whichever tab is first in the strip.
- **Screenshots mask secret-shaped rendered text** — copy chips, code blocks and custom credential displays — not just input/textarea values. Field detection and text-channel scrubbing now share one `secretShaped()` heuristic.
- **Secret scrubbing tuned:** boundary-anchored param matching (innocent `sortkey`/`cachekey` survive, `api_key`/`token`/`csrf`/`otp` don't), plus Anthropic `sk-ant-`, Stripe live keys and Google `ya29.` token shapes.
- **`navigate` waits on `Page.loadEventFired`** (subscribed before the navigate so the event can't be missed) instead of a fixed 1.2s sleep.
- **`browser_await` keeps its own reinstall allowance** — a navigation-heavy wait can no longer leave the snapshot path one strike from a false `TAMPERING`.
- **Toast strings travel as a JSON payload** instead of quote-stripped string interpolation — a tab title ending in a backslash can't break the script.
- **`liveRect` rejects zero-size rects in either dimension**, consistent with the candidate filter.
- **Real entry points replace argv sniffing:** `redhand-mcp` ships `dist/bin.js` (executable) beside `dist/index.js` (library, zero side effects); the CLI ships `dist/redhand.js` the same way. Importing the library can never start a server.
- **PowerShell shortcut creation** uses `-EncodedCommand` with proper `'`-escaping and refuses a browser path that doesn't exist.
- **Launcher-mode warning** — README, `docs/security.md` and `redhand setup` state plainly that `--remote-debugging-port` is an unauthenticated local surface; the bridge exists to avoid it.
- **Hygiene:** `docs/comparison.md` re-verified against shipped v4.0.0; the Glama.ai dogfood sessions moved to `examples/dogfood/`; the GitLab CI mirror runs the full chain including the real-CDP integration job; the Dockerfile is multi-stage, `--prod`-deployed and non-root.

</details>

<details>
<summary><strong>0.x releases</strong></summary>

### v0.3.0

- **Element discovery pierces shadow DOM and same-origin iframes.** The headline: `browser_snapshot` now indexes interactive elements that live inside open **and closed** shadow roots (an `attachShadow` patch installed at document start records every root the page creates) and inside same-origin iframes — with composed viewport rects, so clicks, types and extracts target frame content through the same index addressing. Snapshot lines mark `(shadow)` / `(frame)` origin, and a piercing footer reports what was pierced and what was skipped (cross-origin frames are skipped safely and counted — never a crash). Proven by 24 new executor unit suites and real-CDP e2e tests against fixture pages.
- **`browser_extract`** — structured data: a CSS selector (or index anchor) returns JSON — tables as header-keyed rows, lists/cards as field maps with their form controls. Credential values stay redacted; tokened hrefs are scrubbed.
- **`browser_fill`** — fill many fields in one call, matched by label, aria-label, name, id, placeholder or explicit index across the pierced tree. Radio groups resolve by value, checkboxes from `true`/`false`, selects fire change events, text goes through the humanize dial. Per-field status — ambiguity is reported, never guessed. Verified end-to-end: a full fixture form (text/email/tel/select/checkbox/radio/textarea) filled and checked through the page's own FormData dump.
- **`browser_await`** — condition waits (`{text}` present/gone, `{selector, count}`, `{urlContains}`) polled over the pierced view with a typed TIMEOUT error carrying the last observed state.
- **`browser_console`** — console + uncaught page errors in a ring buffer, scrubbed like network capture, since-filterable.
- **`browser_downloads`** — download lifecycle capture (filename, scrubbed URL, started→completed/canceled) from browser-level CDP events. Modern Chromium removed `Browser.enable`; events ride on `Browser.setDownloadBehavior(eventsEnabled)`. Over the bridge (target-scoped relay) the tool says the channel is unavailable instead of pretending.
- **`browser_screenshot` upgrades** — optional clip to an indexed element's live rect and a temporary highlight outline around an element before capture. Credential masking still wraps every capture.
- **Trusted Types fix.** On pages served with `require-trusted-types-for 'script'`, the visibility overlay crashed every snapshot (`TypeError: ... This document requires 'TrustedHTML' assignment`). Every overlay node is now built with DOM APIs (`createElement`/`textContent`/`appendChild`/`createElementNS`) — no injection sink anywhere in the executor or the cross-tab toast. Regression-tested against a real CSP-served fixture page in the e2e harness.
- **Occluded-tab input fallback.** `Input.dispatchMouseEvent` can stall indefinitely when the operated tab is occluded or in a background window. Input events now carry an 8s per-event timeout; on timeout, clicks fall back to a DOM-level event and the result leads with an explicit `isTrusted=false` warning instead of hanging for 30s.
- **Snapshot performance.** Single-pass rect computation, the integrity flag and the visibility announcement folded into the snapshot call. Measured p50 **≈ 32 ms** on a 570-element fixture through the full production CDP path (v0.1.1 measured 69 ms on a real production page — same methodology in [`docs/benchmarks.md`](docs/benchmarks.md)). The 25 ms end-to-end goal was **not** met on every run (p50 ranged 26–53 ms under machine load); the honest breakdown is in the benchmarks doc.
- **`REDHAND_CDP_HOST`** — some Windows Chromium builds bind the debug port to a LAN interface instead of `127.0.0.1` (observed live: Brave 159 on Windows 11 — `netstat` showed the listener on the LAN address only). Discovery now honors a configurable host; the e2e harness handles both bindings.
- **CLI version sync.** `redhand version` printed 0.1.0 through the 0.2.x releases — now sourced from one constant with a drift test against the npm package and the bridge manifest.

---

### v0.2.1

- **Fixed: the bridge hub never actually listened (issue #1).** v0.2.0 logged "bridge hub listening on ws://127.0.0.1:9223/" without ever calling `hub.start()` — the extension always got connection-refused and `netstat` showed nothing on 9223, exactly as reported on Windows 11 / Brave 158. The hub now binds before the log, the bind is verified against the OS (`server.address()`), and a port conflict fails loudly with a typed error instead of pretending to listen. Stdio EOF now shuts the hub down explicitly. Proven by a regression test that runs the built server and dials the advertised URL.
- **Extension polish.** The bridge no longer dials without a stored token (the confusing `?role=extension&token=` request before pairing), and the popup states the 3-second retry policy up front.

---

### v0.2.0

- **The bridge is here.** The headline promise — *your browser, already running, zero relaunch* — is real: the `redhand-bridge` extension relays `chrome.debugger` over a token-gated localhost WebSocket to the redhand hub. Verified end-to-end on a live browser: pair → list tabs → attach → drive → detach.
- **Instant MCP startup.** The server answers introspection with zero browser attached; the browser connects lazily on the first tool call. Clients that probe the server before the bridge pairs get clean, typed errors instead of hangs.
- **Hardened relay.** Timeout-bounded pending-operation maps on every hop, typed error contracts (`NOT_ATTACHED` / `TAMPERING` / `VALIDATION`), and 11 dedicated relay tests covering attach, detach, error propagation, peer replacement, and garbage-frame resilience.
- **`npm i -g redhand-mcp` / `npx redhand-mcp`** — now published.

---

</details>

---

## Author & credits

Built by [**theredhacker0345**](https://github.com/theredhacker0345) — security researcher. All code is original.

With thanks to [@ttyang57](https://github.com/ttyang57) for the sharp screenshot-masking report that became the v4.3.1 security fix (issue #2).


