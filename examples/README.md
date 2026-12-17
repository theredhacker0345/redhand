# Examples

Runnable sessions against your real browser. Start the browser CDP-ready first
(`redhand setup` shortcut, or launch with `--remote-debugging-port=9222`), then:

```bash
node --experimental-strip-types examples/01-snapshot-click.ts
```

| File | What it shows |
|---|---|
| `01-snapshot-click.ts` | Attach, snapshot a page, click by index, read the state-after diff |
| `02-form-fill.ts` | Humanized typing into fields (ghost vs natural) + select + submit |
| `03-bounty-recon.ts` | Drive a logged-in session behind auth while capturing network requests — the security-research loop |
| `04-bounty-scout.ts` / `04-bounty-scout-list.ts` | Guided scout sessions with the visibility layer on |
| `05-overlay-verify.ts` / `06-tab-toast-verify.ts` | Verify the banner, cursor and cross-tab toast live |
| `07-benchmark.ts` / `08-type-benchmark.ts` | Snapshot/typing latency numbers you can reproduce |
| `99-hub-probe.ts` / `99-live-bridge-e2e.ts` | Bridge hub utilities — probe the relay, drive a full live session |

`dogfood/` holds the real one-off sessions that built the Glama.ai listing —
kept as a work log of the tool driving its own submission, not API docs.

> Use only against systems you own or are authorized to test.
