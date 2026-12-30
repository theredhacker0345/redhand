import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RedhandError } from "@redhand/core";
import { SERVER_VERSION } from "./version.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BridgeHub } from "./bridge-hub.js";
import { loadOrCreatePairingToken } from "./pairing-store.js";
import { BrowserSession } from "./session.js";
import { toolDefinitions, setSetupStatusProvider } from "./tools.js";

export { BrowserSession, type HumanizeMode, type NetworkEntry, type ConsoleEntry, type DownloadEntry } from "./session.js";
export { hubHandshakePrelude } from "./session.js";
export { toolDefinitions, setSetupStatusProvider, type ToolDefinition, type ToolResultContent, type AttachStatus } from "./tools.js";
export { BridgeHub, computeHubHmac, generatePairingToken, type BridgeHubOptions, type BridgeHubTab } from "./bridge-hub.js";

/**
 * The operating manual every MCP client shows the model at connect time.
 * Short, loop-first, and honest about the two behaviors agents most often
 * get wrong: stale indices and redacted credential fields.
 */
export const AGENT_INSTRUCTIONS = [
  "redhand operates the user's real browser — it is already attached, so do not reach for other browser tools; if a capability is missing, say so.",
  "If the first tool call fails or hangs, attach is not ready: call browser_setup — it reports the attach mode and the exact next step (when bridge pairing is pending it hands you the pairing token to relay to the user verbatim). Never operate pages through the redhand CLI — it is setup/ops only; every browser action lives in these tools.",
  "",
  "The loop:",
  "1. browser_snapshot → indexed elements (buttons, links, inputs, selects, textareas) with text, rects and roles.",
  "2. Act by index: browser_click / browser_type / browser_press / browser_select / browser_upload.",
  "3. Every acting tool returns the post-action state — usually enough; take a fresh snapshot only when you need full detail (browser_snapshot with diffOnly:true is the cheap way).",
  "",
  "Shortcuts that save turns:",
  "- browser_act resolves a control by visible text and acts in one call ('Sign in', 'Email') — use it when the label is known.",
  "- browser_fill sets many form fields in one call — never type fields one by one.",
  "- browser_await waits for a page condition instead of guessing with sleeps.",
  "",
  "Multiple tabs:",
  "- browser_tabs lists tabs with target ids; pass tab:<targetId> to ANY tool to operate that tab in the background — the user's focused tab is never disturbed.",
  "- browser_navigate / browser_create_tab move and open pages as trusted navigations (a new tab opens in the background). browser_switch_tab only changes the default tab and never raises it unless bringToFront is set.",
  "",
  "Clicking and dragging:",
  "- browser_click takes variants: button 'right' (context menus — snapshot right after), 'middle' (opens the link in a background tab — then browser_tabs + tab:<targetId> to operate it), count 2/3 for double/triple, holdMs for press-and-hold.",
  "- browser_drag moves an element onto another element or coordinates (sliders, sortable lists, kanban, drop zones) — trusted pressed-mouse input that carries the browser's own HTML5 drag-and-drop and legacy handlers alike.",
  "",
  "Downloads without dialogs:",
  "- browser_downloads_policy (opt-in, browser-wide) points every download at a folder and saves silently — the OS Save-As dialog never opens. It stays in effect until detach restores the user's default; the human's own downloads follow it too, so switch it back or detach when the task is done.",
  "- browser_download_wait blocks until the download finishes and returns its absolute file path — feed that path into browser_upload to move the file elsewhere.",
  "",
  "Two behaviors to expect:",
  "- Indices go stale after navigation or DOM changes. The tools tell you ('take a new snapshot') — re-snapshot, never retry a stale index.",
  "- Credential-field VALUES are redacted in snapshots. Type into them normally; do not try to read them.",
].join("\n");

export interface RedhandServerOptions {
  /** How long bridge mode waits for the extension before falling back to CDP. */
  bridgeWaitMs?: number;
  /**
   * Attach mode:
   *  - "bridge" (default): start the loopback hub; the companion extension
   *    connects the user's RUNNING browser — no relaunch, no debug port.
   *  - "cdp": attach to a browser already launched with --remote-debugging-port.
   */
  mode?: "bridge" | "cdp";
  /** CDP port for "cdp" mode (default 9222 / REDHAND_CDP_PORT). */
  port?: number;
  /** Loopback port for the bridge hub (default 9223 / REDHAND_BRIDGE_PORT). */
  bridgePort?: number;
  /** Host the bridge hub binds (default "127.0.0.1" / REDHAND_BRIDGE_HOST).
   *  Set to a LAN IP when VPN kill-switch software blocks Brave's loopback
   *  sockets — the extension then dials the same host (popup "hub host"). */
  bridgeHost?: string;
  /** Pairing token for the bridge (default: generated). */
  bridgeToken?: string;
  /** Pre-connected session (tests / embedding). Overrides attach modes. */
  session?: BrowserSession;
}

export interface RedhandServer {
  server: McpServer;
  hub: BridgeHub | null;
  /** Re-point the server at a different attach mode (the hub-bind rescue). */
  setMode: (mode: "bridge" | "cdp") => void;
  /** Live attach state for the browser_setup tool. */
  setupInfo: () => Record<string, unknown>;
  /** Attaches to the browser (lazily on first tool call in bridge mode). */
  getSession: () => Promise<BrowserSession>;
  /** The live session without connecting one — shutdown hooks use this to
   *  restore user-visible browser state only when a session actually exists. */
  peekSession: () => BrowserSession | null;
}

/** Build an McpServer whose tools lazily attach to the local browser. */
/** Probe a CDP browser endpoint. True when something answers within the timeout. */
export async function probeCdp(port: number, host: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const res = await fetch(`http:${host}:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export function createServer(options: RedhandServerOptions = {}): RedhandServer {
  const state: { session: BrowserSession | null; mode: "bridge" | "cdp" } = { session: options.session ?? null, mode: options.mode ?? "bridge" };
  const mode = state.mode;
  const cdpPort = options.port ?? Number(process.env["REDHAND_CDP_PORT"] ?? 9222);
  const hub =
    mode === "bridge"
      ? new BridgeHub({
          port: options.bridgePort ?? Number(process.env["REDHAND_BRIDGE_PORT"] ?? 9223),
          host: options.bridgeHost ?? process.env["REDHAND_BRIDGE_HOST"] ?? "127.0.0.1",
          token:
            options.bridgeToken ??
            process.env["REDHAND_BRIDGE_TOKEN"] ??
            /* Persisted across restarts so the extension pairs once — the
               explicit env option still wins for reproducible setups. */
            loadOrCreatePairingToken(),
        })
      : null;

  const getBaseSession = async (): Promise<BrowserSession> => {
    if (state.session !== null) return state.session;
    if (state.mode === "cdp") {
      const cdpHost = process.env["REDHAND_CDP_HOST"] ?? "127.0.0.1";
      state.session = await BrowserSession.connect({ port: cdpPort, host: cdpHost, allowOopif: true });
    } else {
      // Bridge mode: wait for the extension peer, then attach through the hub.
      const deadline = Date.now() + (options.bridgeWaitMs ?? 120_000);
      while ((hub?.extensionConnected ?? false) === false && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 300));
      }
      if (hub === null || !hub.extensionConnected) {
        /* Another redhand instance may hold the browser while this one
           never got paired — if a CDP browser is reachable, operate
           through it instead of dead-ending the agent. */
        const cdpUp = await probeCdp(cdpPort, process.env["REDHAND_CDP_HOST"] ?? "127.0.0.1");
        if (cdpUp) {
          state.mode = "cdp";
          process.stderr.write(`redhand: bridge extension not paired — attaching over CDP on port ${cdpPort} instead\n`);
          state.session = await BrowserSession.connect({ port: cdpPort, host: process.env["REDHAND_CDP_HOST"] ?? "127.0.0.1", allowOopif: true });
          return state.session;
        }
        throw new Error(
          [
            `bridge extension not connected — redhand is in bridge mode and no CDP browser answered on port ${cdpPort}.`,
            "Fix (one time): paste this pairing token into the redhand-bridge extension popup — relay it to the user verbatim:",
            hub?.extensionInstall?.available && hub.extensionInstall.folder
              ? `the extension files are already at ${hub.extensionInstall.folder} (version ${hub.extensionInstall.version}) — chrome://extensions → Developer mode → Load unpacked → select that folder`
              : "download redhand-bridge-<version>.zip from the GitHub release and load it unpacked in chrome://extensions",
            hub === null ? "(no hub available)" : hub.pairingToken,
            `Alternatively: start a browser with --remote-debugging-port=${cdpPort} (redhand setup creates the shortcut) and the next call attaches over CDP.`,
          ].join(" "),
        );
      }
      state.session = await BrowserSession.connect({ wsUrl: hub.agentUrl, token: hub.pairingToken });
    }
    return state.session;
  };

  /* Tab-scoped tools need a tab attached; pure tab management must not grab
   * one — auto-attaching on browser_tabs hijacks whatever tab happens to be
   * first in the strip (often one the user is actively using). */
  const NO_ATTACH_TOOLS = new Set(["browser_tabs", "browser_switch_tab", "browser_setup"]);
  const sessionForTool = (toolName: string) => async (): Promise<BrowserSession> => {
    const session = await getBaseSession();
    if (!NO_ATTACH_TOOLS.has(toolName)) {
      await session.ensureAttached();
    }
    return session;
  };

  const server = new McpServer({ name: "redhand", version: SERVER_VERSION }, { instructions: AGENT_INSTRUCTIONS });
  for (const tool of toolDefinitions()) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.inputSchema }, async (args) => {
      try {
        const content = await tool.run(sessionForTool(tool.name), (args ?? {}) as Record<string, unknown>);
        return { content };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text: `ERROR: ${message}` }], isError: true };
      }
    });
  }
  setSetupStatusProvider(() => ({
    mode: state.mode,
    hubPort: hub?.port ?? null,
    hubExtensionConnected: hub === null ? null : hub.extensionConnected,
    pairingToken: hub === null ? null : hub.pairingToken,
    extensionFolder: hub?.extensionInstall?.folder ?? null,
    extensionVersion: hub?.extensionInstall?.version ?? null,
    extensionAvailable: hub?.extensionInstall?.available ?? false,
    cdpPort,
    attached: state.session !== null,
  }));
  return {
    server,
    hub,
    getSession: sessionForTool("__default__"),
    peekSession: () => state.session,
    setMode: (m) => { state.mode = m; },
    setupInfo: () => ({
      mode: state.mode,
      hubPort: hub?.port ?? null,
      hubExtensionConnected: hub === null ? null : hub.extensionConnected,
      pairingToken: hub === null ? null : hub.pairingToken,
      extensionFolder: hub?.extensionInstall?.folder ?? null,
      extensionVersion: hub?.extensionInstall?.version ?? null,
      extensionAvailable: hub?.extensionInstall?.available ?? false,
      cdpPort,
      attached: state.session !== null,
    }),
  };
}

/**
 * Stdio EOF: the MCP client is gone. Tear the loopback hub down (its listening
 * socket would otherwise hold the process open behind a dead pipe) and exit.
 */
async function shutdownAfterStdioClose(server: RedhandServer, hub: BridgeHub | null): Promise<void> {
  process.stderr.write("redhand: stdio closed — restoring browser state and shutting down\n");
  const live = server.peekSession();
  if (live !== null) {
    /* A silent download policy is browser-wide: restore the user's own
       behavior even when the agent never detached. Bounded so a dead
       connection cannot hang shutdown. */
    await Promise.race([
      live.downloadRestore().catch(() => undefined),
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }
  hub?.close();
  process.exit(0);
}

/** Run the MCP server over stdio; the bridge hub listens for the extension. */
let mainStarted = false;

export async function main(): Promise<void> {
  // One serve per process: importing this module twice in one program must
  // not bind a second hub over a perfectly good one.
  if (mainStarted) return;
  mainStarted = true;
  const mode = (process.env["REDHAND_MODE"] === "cdp" ? "cdp" : "bridge") as "bridge" | "cdp";
  const created = createServer({ mode });
  const { server, hub } = created;
  // Register the EOF hook before anything that can await: a client that dies
  // mid-startup must not leave a hub holding the port behind a dead pipe.
  process.stdin.once("end", () => {
    void shutdownAfterStdioClose(created, hub);
  });
  if (mode === "bridge" && hub !== null) {
    // Bind BEFORE announcing. v0.2.0 logged "listening" here without ever
    // calling hub.start(), so the extension got connection-refused (issue #1).
    try {
      await hub.start();
      /* The pairing token is printed on its own line — never inside a URL,
         so nothing that captures stderr (MCP client logs) learns the secret
         embedded anywhere it can replay. */
      process.stderr.write(
        `redhand bridge hub listening on ${hub.extensionUrl}\n` +
          `pairing token: ${hub.pairingToken}\n` +
          `paste this token into the redhand-bridge extension popup (one time)\n`,
      );
    } catch (err) {
      /* Another redhand MCP server may already own the hub port (two
         clients on one machine). Dead-ending this server is the wrong
         answer when a CDP browser is reachable — operate through that,
         and say loudly which mode won. */
      const cdpPort = Number(process.env["REDHAND_CDP_PORT"] ?? 9222);
      const cdpHost = process.env["REDHAND_CDP_HOST"] ?? "127.0.0.1";
      if (await probeCdp(cdpPort, cdpHost)) {
        created.setMode("cdp");
        process.stderr.write(
          `redhand: bridge hub port taken by another redhand instance — attaching over CDP on port ${cdpPort} instead\n`,
        );
      } else {
        throw new RedhandError(
          "BIND_FAILED",
          "bridge hub port is held by another redhand instance and no CDP browser answered on port " +
            cdpPort +
            " — close the other client's redhand server, or set REDHAND_MODE=cdp in this client's config with a launcher browser up",
          err instanceof Error ? err : undefined,
        );
      }
    }
  }
  if (created.setupInfo().mode === "cdp") {
    process.stderr.write(
      `redhand cdp attach mode — waiting for a browser on port ${process.env["REDHAND_CDP_PORT"] ?? 9222}\n`,
    );
  }
  await server.connect(new StdioServerTransport());
  process.stderr.write(`redhand MCP ready (stdio, ${created.setupInfo().mode} mode) — attach happens lazily on first tool call\n`);
}
