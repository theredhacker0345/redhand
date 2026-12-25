# redhand vs the field (researched 2026-11-21, verified against redhand v4.0.0)

> Status note: the redhand column describes **shipped v4.2.0** behavior — the
> 🚧 marks of the original 2026-11-21 research are all landed.
> Competitor cells were verified against live sources on 2026-11-21; the two
> v4.2.0 capability rows below mark only the redhand column (competitor cells
> pending re-verification, marked —).

| Capability | **redhand** 🚧 | [Playwright MCP](https://github.com/microsoft/playwright-mcp) (MS) | [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) (Google) | [Browser MCP](https://browsermcp.io) | [stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp) | [browser-use](https://github.com/browser-use/browser-use) | [ghost-cursor](https://www.npmjs.com/package/ghost-cursor) |
|---|---|---|---|---|---|---|---|
| Drives **your real browser** | ✅ real profile | 🟡 via their extension | 🟡 own launch / `--autoConnect` | ✅ via their extension | ✅ real Chrome | 🟡 fresh/cloud by default | ❌ (library only) |
| **Logged-in sessions** preserved | ✅ | ✅ (extension mode) | 🟡 | ✅ | ✅ | 🟡 manual profile hack | ❌ |
| **No extension install** | ✅ (launcher mode) | ❌ needs extension | ✅ | ❌ needs extension | ✅ | ✅ | ✅ |
| Attach to **already-running** browser | ✅ bridge extension (v0.2.0) | ✅ | ✅ | ✅ | 🟡 | ❌ | ❌ |
| **Element-index API** (DOM-heuristic discovery) | ✅ core | 🟡 a11y-tree refs | 🟡 uid snapshot | 🟡 basic click/fill | 🟡 DOM extraction | ✅ indexed elements | ❌ |
| **State-after-every-action** (1 round-trip loop) | ✅ core | ❌ | 🟡 | ❌ | ❌ | 🟡 | ❌ |
| **Humanized mouse** (curves, dwell, overshoot) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ (their whole product) |
| **Humanized typing** (cadence, bursts) | ✅ | ❌ | ❌ | ❌ | 🟡 | ❌ | ❌ |
| **Anti-detection hygiene** (no automation flags, lazy domain-enable) | ✅ | ❌ | 🟡 | 🟡 (real-profile fingerprint claim) | ✅ (their focus) | 🟡 | 🟡 (input only) |
| **Network capture** (recon / HAR) | ✅ | ✅ | ✅ | ❌ | ✅ | 🟡 | ❌ |
| **MCP server** (agent contract) | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ (own API) | ❌ |
| **Evaluate JS / screenshots** | ✅ | ✅ | ✅ | 🟡 | ✅ | ✅ | ❌ |
| **Cross-origin iframes pierce** (OOPiF + in-process worlds, one snapshot) | ✅ (v4.3.0) | ✅ (a11y tree covers frames) | 🟡 | 🟡 | 🟡 | 🟡 | ❌ |
| Chrome / **Brave** / Edge support | ✅ all Chromium | ✅ | Chrome only-ish | Chrome | Chrome-family | ✅ | ✅ |
| Self-hosted, local-only | ✅ (BSL 1.1 — free for individuals/security research) | ✅ | ✅ | 🟡 free tier, closed extension | ✅ | ✅ | ✅ |
| **Security-research / bounty workflow** positioning | ✅ the niche | ❌ | ❌ | ❌ | 🟡 stealth-scraping | ❌ | ❌ |
| **Drag-and-drop** (HTML5 `draggable` + legacy handlers, humanized path) | ✅ v4.2.0 | — | — | — | — | — | — |
| **Silent download control** (no OS Save-As dialog, absolute path back, agent-driveable download→upload loop) | ✅ v4.2.0 | — | — | — | — | — | — |
| **Click variants** (right/middle/double/triple/press-and-hold, trusted input) | ✅ v4.2.0 | — | — | — | — | — | — |

Legend: ✅ yes · 🟡 partial/workaround · ❌ no · 🚧 redhand v1 target · 🔜 phase-2

## Takeaways

1. **Every ingredient exists somewhere** — but no single tool combines
   real-profile + element-index precision + humanized input + network capture + MCP.
   The combination is the product.
2. **The structural gap closed in v0.2.0:** attaching to an *already-running*
   browser is now the bridge extension — a token-gated localhost relay that
   holds `chrome.debugger`, no relaunch, no native messaging. The launcher
   shortcut remains the extension-free alternative.
3. **Anti-detect layers are complementary, not competitive:** CloakBrowser/Camoufox/
   patchright fight on the *fingerprint* layer (patched browsers). redhand fights on the
   *behavior* layer (humanized input dynamics) while driving a genuine browser —
   real profile + real Chrome means we inherit fingerprint authenticity for free.
4. **Market validation:** Microsoft and Google both ship official MCP browser servers —
   demand is proven. Their audiences are developers debugging and general agent
   automation; neither prioritizes humanization or the security-research workflow.
   That specialization is the moat — move fast.

## Sources (verified 2026-11-21)

- Playwright MCP: https://github.com/microsoft/playwright-mcp · https://playwright.dev/mcp/configuration/browser-extension
- chrome-devtools-mcp: https://github.com/ChromeDevTools/chrome-devtools-mcp · https://developer.chrome.com/blog/devtools-mcp · https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session
- Browser MCP: https://browsermcp.io · https://chromewebstore.google.com/detail/browser-mcp-let-ai-use-yo/bjfgambnhccakkhmkepdoekmckoijdlc · https://github.com/browsermcp/mcp
- stealth-browser-mcp: https://github.com/vibheksoni/stealth-browser-mcp
- ghost-cursor: https://www.npmjs.com/package/ghost-cursor · https://github.com/reaz1995/ghost-cursor-playwright
- browser-use: https://github.com/browser-use/browser-use
- Anti-detect ecosystem: https://github.com/CloakHQ/cloakbrowser · https://www.clearcotelabs.com/features/humanized-input
