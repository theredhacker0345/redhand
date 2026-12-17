#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { BrowserSession, main as serveMcp } from "redhand-mcp";
import { parseArgs } from "./args.js";
import { CLI_VERSION } from "./version.js";

/**
 * redhand CLI — setup wizard, attach inspector, and MCP server launcher.
 * The runtime dependency list is closed by policy, so argument parsing and
 * platform integration are hand-rolled here.
 */

const HELP = `redhand — the agent's hand inside your browser

Usage:
  redhand serve [--port 9222]    Run the MCP server (stdio) against the local browser
  redhand attach [--port 9222]   List browser tabs reachable over CDP
  redhand setup                  Print per-platform setup steps
  redhand version                Print version

Environment:
  REDHAND_CDP_PORT               CDP port override (default 9222)
  REDHAND_CDP_HOST               CDP host override (default 127.0.0.1; some
                                 Windows browsers bind the debug port to a
                                 LAN interface instead)
  REDHAND_MODE                   "cdp" skips the bridge hub for direct
                                 debug-port attach`;

const SETUP_STEPS = `redhand setup — one-time setup

1. Close your browser fully.
2. Relaunch it from the shortcut redhand created (see below) — same profile,
   same sessions, now reachable over CDP.
3. Load the bridge extension (optional, for attach-to-running-browser):
   chrome://extensions -> Developer mode -> Load unpacked -> select ./bridge
4. Add the MCP server to your AI client:

   {"mcpServers": {"redhand": {"command": "npx", "args": ["redhand-mcp"]}}}

The launcher shortcut launches your browser with the debug port enabled.

SECURITY WARNING — launcher mode: --remote-debugging-port enables the Chrome
DevTools Protocol, which has NO authentication. While that browser runs, any
process on your machine can attach to it and drive it. The bridge extension
(token-gated, challenge-response) exists precisely to avoid this — prefer it.
If you use the launcher, close the browser when the automation is done.

Re-run "redhand setup --create-shortcut" to (re)create it.`;

/** PowerShell single-quoted string: the only safe delimiter — an embedded
 *  apostrophe doubles (''), nothing else is special inside it. */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function createWindowsShortcut(browserPath: string, shortcutPath: string, port: number): void {
  /* Refuse to build a shortcut for a browser that is not installed — the
     debug port is a powerful surface and a dead link makes it worse. */
  if (!existsSync(browserPath)) {
    process.stderr.write(`shortcut not created: browser not found at ${browserPath}\n`);
    return;
  }
  const script = [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(shortcutPath)})`,
    `$s.TargetPath = ${psQuote(browserPath)}`,
    `$s.Arguments = '--remote-debugging-port=${port}'`,
    "$s.Save()",
  ].join("; ");
  /* -EncodedCommand passes the script base64/UTF-16LE: no shell or PowerShell
     parsing layer between us and the script, so quoting cannot break. */
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  execFile("powershell", ["-NoProfile", "-EncodedCommand", encoded], (err) => {
    if (err !== null) {
      process.stderr.write(`shortcut creation failed: ${err.message}\n`);
      return;
    }
    process.stdout.write(`shortcut written: ${shortcutPath}\n`);
  });
}

async function runAttach(port?: number): Promise<void> {
  const session = await BrowserSession.connect({ port: port ?? 9222 });
  const tabs = await session.tabs();
  for (const tab of tabs) {
    process.stdout.write(`${tab.targetId}  "${tab.title ?? ""}"  ${tab.url ?? ""}\n`);
  }
  process.stdout.write(`${tabs.length} tab(s) reachable\n`);
  await session.detach();
}

/** Entry point — degrades to help on anything unknown (defensive CLI). */
export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  switch (args.command) {
    case "serve": {
      if (args.port !== undefined) {
        process.env["REDHAND_CDP_PORT"] = String(args.port);
      }
      await serveMcp();
      return;
    }
    case "attach": {
      await runAttach(args.port);
      return;
    }
    case "setup": {
      process.stdout.write(SETUP_STEPS + "\n");
      if (args.flags["create-shortcut"] === "true") {
        const browserPath = args.flags["browser"] ?? "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
        const desktop = args.flags["desktop"] ?? "C:\\Users\\Public\\Desktop";
        createWindowsShortcut(browserPath, `${desktop}\\Browser (redhand).lnk`, args.port ?? 9222);
      }
      return;
    }
    case "version": {
      process.stdout.write(`redhand ${CLI_VERSION}\n`);
      return;
    }
    case "help": {
      process.stdout.write(HELP + "\n");
      return;
    }
  }
}
