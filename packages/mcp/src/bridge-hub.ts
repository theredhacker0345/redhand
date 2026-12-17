import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { RedhandError } from "@redhand/core";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";

/**
 * BridgeHub — the localhost hub that lets the redhand-bridge MV3 extension
 * expose the user's RUNNING browser to redhand without a debug-port relaunch.
 *
 * Peers (both token-gated, loopback-only):
 *   - role=extension  the companion extension's service worker, which executes
 *                     chrome.debugger operations inside the browser
 *   - role=agent      a CdpClient speaking browser-level CDP JSON frames
 *
 * The hub translates between the two:
 *   agent frame {id, method:"Target.getTargets"}        → tabs query
 *   agent frame {id, method:"Target.attachToTarget"}    → debugger attach
 *   agent frame {id, method:"Target.detachFromTarget"}  → debugger detach
 *   agent frame {id, method, params, sessionId}         → debugger sendCommand
 *   extension event {tabId, method, params}             → agent event {method, params, sessionId}
 *
 * The agent's sessionId is the (stringified) tab id; the extension maps it back.
 * The hub pings the extension every 20s to keep the MV3 service worker alive.
 */

export interface BridgeHubOptions {
  port?: number;
  host?: string;
  /** Pairing token both peers must present. Auto-generated when omitted. */
  token?: string;
  /** Ping interval for the extension keepalive (ms). */
  pingIntervalMs?: number;
  /** Optional debug logger (frame + relay tracing). */
  debugLog?: (line: string) => void;
}

export interface BridgeHubTab {
  targetId: string;
  title: string;
  url: string;
  active: boolean;
}

const inboundSchema = z.object({
  op: z.string().optional(),
  id: z.number().optional(),
  sessionId: z.string().optional(),
  reqId: z.string().optional(),
  tabId: z.number().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
  message: z.string().optional(),
  tabs: z
    .array(
      z.object({
        targetId: z.string(),
        title: z.string().optional(),
        url: z.string().optional(),
        active: z.boolean().optional(),
      }),
    )
    .optional(),
});

type Inbound = z.infer<typeof inboundSchema>;

interface PendingExt {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function generatePairingToken(): string {
  /* CSPRNG, not Math.random — the token is the hub's entire security
     boundary, so its entropy must not depend on a PRNG tuned for speed. */
  return randomBytes(24).toString("hex");
}

function inboundFrame(data: string): Inbound | null {
  try {
    return inboundSchema.parse(JSON.parse(data));
  } catch {
    return null;
  }
}

const EXT_TIMEOUT_MS = 15_000;

/** Map extension tab reports to CDP TargetInfo shape (all bridge tabs are pages). */
function tabsToTargetInfos(tabs: BridgeHubTab[]): Array<{
  targetId: string;
  type: string;
  title?: string;
  url?: string;
  attached?: boolean;
}> {
  return tabs.map((t) => ({
    targetId: t.targetId,
    type: "page",
    title: t.title || undefined,
    url: t.url || undefined,
    attached: false,
  }));
}

export class BridgeHub {
  private wss: WebSocketServer | null = null;
  private extensionSocket: WebSocket | null = null;
  private agentSocket: WebSocket | null = null;
  private readonly token: string;
  private port = 0;
  private readonly host: string;
  private readonly pingIntervalMs: number;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private debugLog: ((line: string) => void) | null = null;
  private extReqCounter = 0;
  private readonly pendingExt = new Map<string, PendingExt>();
  private eventRelay: ((frame: object) => void) | null = null;
  private tabsCache: BridgeHubTab[] = [];


  constructor(options: BridgeHubOptions = {}) {
    this.port = options.port ?? 9223;
    this.host = options.host ?? "127.0.0.1";
    this.token = options.token ?? generatePairingToken();
    this.pingIntervalMs = options.pingIntervalMs ?? 20_000;
    this.debugLog = (options as { debugLog?: (line: string) => void }).debugLog ?? null;
  }

  /** The URL agents connect to (CdpClient.connect accepts this directly). */
  get agentUrl(): string {
    return `ws://${this.host}:${this.port}/?role=agent&token=${encodeURIComponent(this.token)}`;
  }

  /** The URL the bridge extension connects to (loopback only). */
  get extensionUrl(): string {
    return `ws://${this.host}:${this.port}/?role=extension&token=${encodeURIComponent(this.token)}`;
  }

  get bridgePort(): number {
    return this.port;
  }

  get pairingToken(): string {
    return this.token;
  }

  get extensionConnected(): boolean {
    return this.extensionSocket !== null;
  }

  get agentConnected(): boolean {
    return this.agentSocket !== null;
  }

  /** Tabs from the most recent extension query (active flag included). */
  get cachedTabs(): BridgeHubTab[] {
    return this.tabsCache;
  }

  /** Register a callback for CDP events relayed from the browser. */
  onEvent(handler: (frame: object) => void): () => void {
    this.eventRelay = handler;
    return () => {
      if (this.eventRelay === handler) this.eventRelay = null;
    };
  }

  /** Start listening. Resolves only once the socket is GENUINELY bound on the
   *  advertised loopback endpoint — issue #1 was a "listening" log with nothing
   *  behind it because start() was never awaited at all. */
  start(): Promise<void> {
    if (this.wss !== null) {
      return Promise.reject(new RedhandError("BIND_FAILED", "bridge hub already started"));
    }
    const wss = new WebSocketServer({
      host: this.host,
      port: this.port,
      verifyClient: (info: { req: { url?: string | undefined } }) => {
        const url = new URL(info.req.url ?? "/", "http://localhost");
        const role = url.searchParams.get("role");
        const token = url.searchParams.get("token");
        return token === this.token && (role === "agent" || role === "extension");
      },
    });
    this.wss = wss;
    return new Promise((resolve, reject) => {
      const fail = (err: unknown): void => {
        wss.close();
        reject(new RedhandError("BIND_FAILED", this.bindFailureMessage(err), err));
      };
      wss.once("error", fail);
      wss.once("listening", () => {
        try {
          this.adoptBoundAddress(wss.address());
        } catch (err) {
          fail(err);
          return;
        }
        // After listen, server errors are log events — an unhandled "error"
        // event would take the whole MCP process down mid-session.
        wss.removeAllListeners("error");
        wss.on("error", (err: Error) => this.logServer(`hub.server error: ${err.message}`));
        wss.on("connection", (socket: WebSocket, request: IncomingMessage) => this.onConnection(socket, request));
        resolve();
      });
    });
  }

  private bindFailureMessage(err: unknown): string {
    const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === "EADDRINUSE") {
      return `bridge hub failed to listen on ${this.host}:${this.port} — address already in use (is another redhand instance running?)`;
    }
    const message = err instanceof Error ? err.message : String(err ?? "unknown error");
    return `bridge hub failed to listen on ${this.host}:${this.port}: ${message}`;
  }

  /** Server-level log sink: debugLog when wired to serve() callers, stderr otherwise. */
  private logServer(line: string): void {
    if (this.debugLog !== null) {
      this.debugLog(line);
      return;
    }
    process.stderr.write(`redhand hub: ${line}\n`);
  }

  /** Verify what the OS actually bound before we advertise it anywhere. */
  private adoptBoundAddress(addr: string | AddressInfo | null): void {
    if (addr === null || typeof addr !== "object" || typeof addr.port !== "number") {
      throw new RedhandError("BIND_FAILED", `bridge hub bound without an address to report (${String(addr)})`);
    }
    if (addr.address !== this.host) {
      throw new RedhandError("BIND_FAILED", `bridge hub bound to ${addr.address}, not the configured host ${this.host}`);
    }
    if (this.port === 0) {
      this.port = addr.port;
    } else if (addr.port !== this.port) {
      throw new RedhandError("BIND_FAILED", `bridge hub bound to port ${addr.port}, not the configured ${this.port}`);
    }
  }

  close(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.extensionSocket?.close();
    this.agentSocket?.close();
    this.wss?.close();
    this.extensionSocket = null;
    this.agentSocket = null;
    this.wss = null;
  }

  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    const url = new URL(request.url ?? "/", "http://localhost");
    const role = url.searchParams.get("role");
    if (role === "extension") {
      // One extension peer at a time; a reconnect replaces a dead socket.
      this.extensionSocket?.close(4000, "replaced");
      this.extensionSocket = socket;
      socket.on("message", (data: unknown) => this.onExtensionFrame(String(data)));
      socket.on("close", () => {
        if (this.extensionSocket === socket) {
          this.extensionSocket = null;
        }
        if (this.pingTimer !== null) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
      });
      // Keepalive: the MV3 service worker stays alive while the socket is
      // active, so the hub pings it on a fixed interval.
      this.pingTimer = setInterval(() => {
        if (this.extensionSocket === socket) {
          socket.send(JSON.stringify({ op: "ping" }));
        } else if (this.pingTimer !== null) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
      }, this.pingIntervalMs);
      return;
    }
    if (role === "agent") {
      this.agentSocket?.close(4000, "replaced");
      this.agentSocket = socket;
      socket.on("message", (data: unknown) => this.onAgentFrame(String(data)));
      socket.on("close", () => {
        if (this.agentSocket === socket) {
          this.agentSocket = null;
            }
      });
    }
  }

  private onAgentFrame(data: string): void {
    this.debugLog?.(`hub.onAgentFrame: ${data.slice(0, 120)}`);
    const frame = inboundFrame(data);
    if (frame === null) return;
    const id = frame.id;
    const method = frame.method;
    const params = (frame.params ?? {}) as Record<string, unknown>;
    const sessionId = frame.sessionId;
    if (typeof id !== "number" || typeof method !== "string") return;

    if (method === "Target.getTargets") {
      const reqId = this.nextExtReq();
      this.pendingExt.set(reqId, {
        resolve: (result) => {
          const tabs = (result as { tabs?: BridgeHubTab[] }).tabs ?? [];
          this.tabsCache = tabs;
          this.replyToAgent(id, { targetInfos: tabsToTargetInfos(tabs) });
        },
        reject: (err) => this.rejectAgent(id, err.message),
        timer: setTimeout(() => {
          this.pendingExt.delete(reqId);
          this.rejectAgent(id, "tabs query timed out over the bridge");
        }, EXT_TIMEOUT_MS),
      });
      this.sendToExtension({ op: "tabsReq", reqId });
      return;
    }
    if (method === "Target.attachToTarget") {
      const tabId = Number(params["targetId"]);
      /* A previous agent session that died without detaching leaves our own
         chrome.debugger attachment behind; the next attach then fails with
         "Another debugger is already attached". Drop the stale one first —
         detaching a tab nobody holds rejects harmlessly. */
      void this.extDetachQuiet(tabId).then(() => {
        const reqId = this.nextExtReq();
        this.pendingExt.set(reqId, {
          resolve: (result) => {
            void result;
            this.replyToAgent(id, { sessionId: String(tabId) });
          },
          reject: (err) => this.rejectAgent(id, err.message),
          timer: setTimeout(() => {
            this.pendingExt.delete(reqId);
            this.rejectAgent(id, "attach timed out over the bridge");
          }, EXT_TIMEOUT_MS),
        });
        this.sendToExtension({ op: "ext-attach", reqId, tabId });
      });
      return;
    }
    if (method === "Target.detachFromTarget") {
      const tabId = Number(params["sessionId"]);
      const reqId = this.nextExtReq();
      this.pendingExt.set(reqId, {
        resolve: () => this.replyToAgent(id, {}),
        reject: (err) => this.rejectAgent(id, err.message),
        timer: setTimeout(() => {
          this.pendingExt.delete(reqId);
          this.rejectAgent(id, "detach timed out over the bridge");
        }, EXT_TIMEOUT_MS),
      });
      this.sendToExtension({ op: "ext-detach", reqId, tabId });
      return;
    }
    if (sessionId !== undefined) {
      const tabId = Number(sessionId);
      const reqId = `x${this.extReqCounter++}`;
      this.pendingExt.set(reqId, {
        resolve: (result) => this.replyToAgent(id, result ?? null),
        reject: (err) => this.rejectAgent(id, err.message),
        timer: setTimeout(() => {
          this.pendingExt.delete(reqId);
          this.rejectAgent(id, `CDP ${method} timed out over the bridge`);
        }, EXT_TIMEOUT_MS),
      });
      this.sendToExtension({ op: "ext-cdp", reqId, tabId, method, params });
      return;
    }
    // Browser-level methods without a tab — report unsupported so callers
    // fail loudly instead of hanging.
    this.rejectAgent(id, `not supported over the bridge: ${method}`);
  }

  private onExtensionFrame(data: string): void {
    this.debugLog?.(`hub.onExtensionFrame: ${data.slice(0, 120)}`);
    const frame = inboundFrame(data);
    if (frame === null) return;
    const reqId = frame.reqId ?? "";
    switch (frame.op) {
      case "pong":
      case "hello-ack":
        return;
      case "tabsRes": {
        const pending = this.pendingExt.get(reqId);
        if (!pending) return;
        this.pendingExt.delete(reqId);
        clearTimeout(pending.timer);
        const tabs = (frame.tabs ?? []).map(function (t) {
          return { targetId: t.targetId, title: t.title ?? "", url: t.url ?? "", active: t.active ?? false };
        });
        this.tabsCache = tabs;
        pending.resolve({ targetInfos: tabsToTargetInfos(tabs), tabs });
        return;
      }
      case "ext-attached":
      case "ext-cdp-res":
      case "ext-detached": {
        const pending = this.pendingExt.get(reqId);
        if (!pending) return;
        this.pendingExt.delete(reqId);
        clearTimeout(pending.timer);
        pending.resolve(frame.result ?? null);
        return;
      }
      case "ext-detach-error":
      case "ext-cdp-err":
      case "ext-attach-error":
      case "ext-error": {
        const pending = this.pendingExt.get(reqId);
        if (!pending) return;
        this.pendingExt.delete(reqId);
        clearTimeout(pending.timer);
        pending.reject(new Error(frame.message ?? "bridge operation failed"));
        return;
      }
      case "event": {
        const tabId = frame.tabId;
        const method = frame.method;
        if (typeof tabId !== "number" || typeof method !== "string") return;
        this.eventRelay?.({
          method,
          params: frame.params ?? {},
          sessionId: String(tabId),
        });
        return;
      }
      default:
        return;
    }
  }

  private replyToAgent(id: number, result: unknown): void {
    this.agentSocket?.send(JSON.stringify({ id, result }));
  }

  private rejectAgent(id: number, message: string): void {
    this.agentSocket?.send(JSON.stringify({ id, error: { code: -32000, message } }));
  }

  private sendToExtension(message: object): void {
    this.debugLog?.(`hub.sendToExtension: ${JSON.stringify(message).slice(0, 120)}`);
    this.extensionSocket?.send(JSON.stringify(message));
  }

  private nextExtReq(): string {
    const id = `x${this.extReqCounter++}`;
    return id;
  }

  /**
   * Best-effort drop of a chrome.debugger attachment we own on this tab.
   * Resolves whether or not the tab was attached (a detach with no
   * attachment rejects; that is not a failure here). Bounded so a dead
   * extension cannot stall the attach path.
   */
  private extDetachQuiet(tabId: number): Promise<void> {
    return new Promise((resolve) => {
      const reqId = this.nextExtReq();
      const finish = () => {
        this.pendingExt.delete(reqId);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 1500);
      this.pendingExt.set(reqId, { resolve: finish, reject: finish, timer });
      this.sendToExtension({ op: "ext-detach", reqId, tabId });
    });
  }
}
