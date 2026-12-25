# Security model

## Trust boundaries

| Surface | Trust model |
|---|---|
| MCP server | Binds **localhost only** (stdio = no socket at all). Remote HTTP transport is opt-in and phase-2. |
| Pairing | The hub challenges every connection with a random nonce; peers answer HMAC-SHA256(nonce, token). The token never rides a URL — a captured connection cannot be replayed. The token is printed once to stderr for the popup; treat MCP client logs as sensitive. Wrong or missing answers are closed with 4401. |
| Tab attach | Per-tab, explicit, visible: Chrome shows the "started debugging" banner while `chrome.debugger` is attached. redhand never tries to hide it. |
| Kill switch | `session.detach()` + extension "Detach current tab" button + closing the MCP process all sever control immediately. |

## What redhand can do while attached

Read the attached tab's DOM, dispatch trusted input, evaluate JS, capture screenshots, observe network requests **of that tab**. That is the same trust level as handing the agent the page yourself — attach deliberately, per tab.

## Downloads (4.2.0)

Browser-level download capture sees **every download in the browser while attached — including ones the human starts by hand**. 4.1 surfaced their (scrubbed) URLs; 4.2 adds the absolute `filePath` once a download completes, and `browser_download_wait` can return a manual download's path if the agent asks without a timestamp scope. Filenames are page-controlled data (Content-Disposition / download attribute) — treated as untrusted, like tab titles; the on-disk location of a silent-mode download stays under the configured folder because Chromium sanitizes suggested filenames, which redhand trusts but does not re-validate.

The silent download policy is **browser-wide and user-visible by design**: while it is active the human's own downloads land in the agent's folder with no Save-As dialog. It is opt-in per session, restored by detach and by process shutdown, and a failed restore is retried on the next attach rather than forgotten. Two residual risks worth stating: a hostile page can prompt-inject the agent into choosing a folder or triggering downloads (the same injection surface as every other tool), and silent mode means a hostile page can generate unbounded silent disk writes — no size cap, no origin allowlist. Run silent mode for the task, then detach.
## What redhand deliberately does not do

- **No cloud.** Everything is local; nothing phones home.
- **No cookie scraping.** The tool has no cookie API surface at all — a deliberate omission that keeps the security story simple.
- **No fingerprint patching.** We drive the genuine browser. Anti-detect is a *behavior* layer (humanized dynamics), not an environment layer.

## The launcher trade-off, stated plainly

`redhand setup`'s desktop shortcut starts the browser with `--remote-debugging-port`. The Chrome DevTools Protocol has **no authentication** — while that browser runs, any process on your machine can attach, read the DOM of every tab, capture screenshots and drive input. That is the price of the launcher mode; the bridge extension (HMAC-gated loopback relay) exists to avoid it. If your threat model includes untrusted local software, use the bridge and close the launcher browser when done.
- **No stealth marketing.** The honest claim: your own automation on your own accounts and authorized targets won't behave like a bot. Defeating the hardest anti-bot stacks is not a design goal and not a promise.

## Cross-origin frame worlds (v4.3.0)

In-process cross-origin frames are pierced through Chrome **isolated worlds** (`Page.createIsolatedWorld`, world name `redhand-frame-world`). The boundary properties that matter:
- **Origin isolation holds.** An isolated world shares the frame's DOM but nothing with any other origin — it sees the frame's own document and nothing else. This is the same boundary an out-of-process frame session sits behind.
- **Universal access stays inside the frame.** `grantUniveralAccess` grants the world access to the frame's own origin; it does not bridge origins. No cross-origin storage, DOM or credential surface becomes reachable.
- **What crosses to the agent:** element text, placeholder, rect, role — the same fields the executor already returns for same-origin frames and OOPiF sessions. Typed as an honest feature: an agent operating a page sees the page.
- **Executor in the world, not the page.** The executor installs in the isolated world, invisible to page scripts (worlds are DOM-visible, JS-isolated — the page cannot detect or tamper with it, and vice versa: tampering checks stay per-world).

## Dependency hygiene

- Runtime deps: `ws`, `zod`, `@modelcontextprotocol/sdk`, `devtools-protocol` — nothing else without an explicit decision record.
- Lockfile-pinned; `pnpm audit --prod` is a CI gate; publish uses npm provenance.
- The in-page executor ships as one zero-dependency file — auditable in a single read.

## Disclosure

Found a security issue in redhand? Email **ubaid0345@proton.me** — please do not open a public issue for exploitable bugs. Give us 90 days for a fix before public disclosure.
