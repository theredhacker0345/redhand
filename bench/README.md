# OperatorBench

A fixed, deterministic exam for browser-operating tools — scored on **server
truth**, not on what a page displays. If a tool claims it is better than
redhand, it takes this exam. The scorecard is the argument.

## What it measures

Three numbers per task:

- **pass/fail** — did the right bytes arrive at the right server endpoint
  (form payloads with exact values, upload checksums, answered ids)? A tool
  that "looks like it worked" but never delivered the payload fails.
- **turns** — MCP tool round-trips consumed. Precision surfaces score low;
  snapshot-guessing loops score high. Fewer turns at the same success rate is
  strictly better.
- **wall seconds** — end-to-end time per task.

There is no model in the loop: the task scripts are disciplined operator
scripts written against a tool interface. That is deliberate — it measures
the **capability ceiling of the tool suite itself** (what a competent agent
could achieve), deterministically, at zero token cost, and identically for
every competitor. An agent-level leaderboard (LLM-in-the-loop) may come later.

## Anti-gaming, by construction

1. **Server-truth verification.** Every task checks `GET /state` on the
   fixture server — form payloads, upload sha256 checksums, answered ids.
   DOM assertions are never trusted.
2. **Per-run nonces.** Every form value, table row, and upload is derived
   from a fresh run nonce. A run cannot be memorized, pre-baked, or replayed.
3. **Local fixtures, two real origins.** All pages are served by the harness
   from `127.0.0.1:8791` (app) and `:8792` (frame host). Different ports are
   different web origins, so the cross-origin frame tasks exercise a genuine
   browser boundary — no simulation, no external-site flakiness.
4. **Decoys.** `t18-stale-recovery` moves the real control and parks a
   Cancel button in its old position: coordinate-guessers record the wrong
   answer and fail; index-addressed tools that validate liveness pass.
5. **Turn accounting in the driver.** Every MCP round-trip counts, including
   re-snapshots and retries. There is no "quiet" path to a good score.

## Running

Requires the MCP server under test plus a browser attached the way that
server expects (for redhand: the bridge extension, or a debug port).

```bash
pnpm install
pnpm build                 # once, so packages/mcp/dist/bin.js exists
node bench/run.mjs                                  # default: local redhand build
node bench/run.mjs --server "npx redhand-mcp" --label redhand-npm
node bench/run.mjs --filter t09-iframe-cross-origin
node bench/run.mjs --selftest          # verifies the harness without a browser
```

Scorecards print to stdout and are written to `bench/results/<label>.json`.

## The adapter contract

Tasks only use this interface (`bench/driver.mjs`):

| method | meaning |
|---|---|
| `snapshot({diffOnly})` | indexed interactive elements: `{index, tag, text, x, y, width, height}` |
| `click(i)` / `hover(i)` / `type(i, text)` | act on an index |
| `press(key)` / `scroll(dir, notches)` / `select(i, value)` | primitives |
| `upload(i, paths)` | real files into a file input |
| `evaluate(expr)` | JS in the page, JSON result |
| `awaitCondition(spec)` / `waitSettled()` | waits |
| `tabs()` / `switchTab(id)` | tab surface |
| `extract(spec)` / `network(since)` | observation |

The default `RedhandAdapter` maps this onto redhand's 20 tools. A competitor
server supplies its own adapter object with the same methods — the tasks never
change. A missing capability fails its tasks honestly (e.g., no upload tool →
`t11`/`t12` fail; no frame piercing → `t08`–`t10` fail).

## The tasks

| id | scenario | what it separates |
|---|---|---|
| t01 | 6-field registration (select + checkbox) | basic act-loop completeness |
| t02 | inline validation: fail once, read the errors, correct | does the tool surface let the agent SEE errors |
| t03 | login with supplied credentials | redacted-field typing |
| t04 | 3-step wizard, state carried, derived pricing | multi-surface state |
| t05 | extract the max-growth row from a table | structured extraction |
| t06 | find one qualifying record across 5 paginated pages | navigation + reading |
| t07 | open AND closed shadow roots | piercing depth |
| t08 | form inside a same-origin iframe | frame handling |
| t09 | payment widget in a genuinely cross-origin iframe | OOPiF |
| t10 | frame within a frame (two origin crossings) | nested offset composition |
| t11 | upload one PNG (checksum verified) | file-input support |
| t12 | upload two files, both verified | multi-file support |
| t13 | hover reveals a menu, then click inside it | real hover events |
| t14 | scroll-load a 120-item feed, open the target | scroll + incremental DOM |
| t15 | disabled button unlocks after 4s | waiting discipline (turns show spam) |
| t16 | click Buy, read the fired request's sku, report it | network observation |
| t17 | open a second tab, carry a value back | tab surface |
| t18 | control is replaced mid-flight; decoy takes its spot | stale-index detection |

## Adding a task

Add a fixture page to `bench/pages.mjs` (a `page()` builder keyed by task id;
frame variants get a `frame()` builder served from the frame origin) and a task
to `bench/tasks.mjs` that verifies server truth. Data a task must predict comes
from the same generators the page renders — never duplicated. Then add it to
this table. Run `node bench/run.mjs --selftest` — it refuses to pass while a
page is unreachable or a task is malformed.
