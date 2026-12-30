/**
 * redhand-bridge background service worker (MV3).
 *
 * The missing piece that lets redhand drive the user's RUNNING browser:
 * - holds the `debugger` permission and relays chrome.debugger commands
 *   over a localhost WebSocket loopback to the redhand server
 * - no debug-port relaunch, no native messaging, no per-OS registration
 * - pairing token gates the loopback; the server binds 127.0.0.1 only
 *
 * Wire protocol (JSON frames over the loopback WS) — must match BridgeHub:
 *   hub → extension:
 *     {op:"ping"}                              → {op:"pong"}
 *     {op:"tabsReq", reqId}                    → {op:"tabsRes", reqId, tabs}
 *     {op:"ext-attach", reqId, tabId}          → {op:"ext-attached"|"ext-attach-error", reqId, tabId, message?}
 *     {op:"ext-detach", reqId, tabId}          → {op:"ext-detached", reqId, tabId}
 *     {op:"ext-cdp", reqId, tabId, method, params} → {op:"ext-cdp-res"|"ext-cdp-err", reqId, result?|message?}
 *   extension → hub:
 *     {op:"event", tabId, method, params}      → chrome.debugger.onEvent relay
 */

interface HubMessage {
  op: string;
  /** Server version, announced in auth-ok — drives the popup's update hint. */
  serverVersion?: string;
  reqId?: string;
  tabId?: number;
  method?: string;
  params?: Record<string, unknown>;
  /** Handshake challenge nonce (hub → extension). */
  nonce?: string;
}

interface DebugTarget {
  tabId: number;
}

let ws: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function post(message: object): void {
  if (ws !== null && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

async function debuggerAttach(target: DebugTarget): Promise<void> {
  await chrome.debugger.attach(target as chrome.debugger.TargetInfo, "1.3");
}

async function debuggerDetach(target: DebugTarget): Promise<void> {
  await chrome.debugger.detach(target as chrome.debugger.TargetInfo);
}

async function debuggerSend(target: DebugTarget, method: string, params?: object): Promise<unknown> {
  return chrome.debugger.sendCommand(target as chrome.debugger.TargetInfo, method, params ?? {});
}

async function handleHubMessage(msg: HubMessage): Promise<void> {
  switch (msg.op) {
    case "ping": {
      post({ op: "pong" });
      return;
    }
    case "tabsReq": {
      const tabs = await chrome.tabs.query({});
      post({
        op: "tabsRes",
        reqId: msg.reqId,
        tabs: tabs.map((t) => ({
          targetId: String(t.id),
          title: t.title ?? "",
          url: t.url ?? "",
          active: t.active ?? false,
        })),
      });
      return;
    }
    case "ext-attach": {
      if (typeof msg.tabId !== "number") return;
      try {
        await debuggerAttach({ tabId: msg.tabId });
        post({ op: "ext-attached", reqId: msg.reqId, tabId: msg.tabId });
      } catch (err) {
        post({ op: "ext-attach-error", reqId: msg.reqId, tabId: msg.tabId, message: String(err) });
      }
      return;
    }
    case "ext-detach": {
      if (typeof msg.tabId !== "number") return;
      try {
        await debuggerDetach({ tabId: msg.tabId });
        post({ op: "ext-detached", reqId: msg.reqId, tabId: msg.tabId });
      } catch (err) {
        post({ op: "ext-detach-error", reqId: msg.reqId, tabId: msg.tabId, message: String(err) });
      }
      return;
    }
    case "ext-cdp": {
      if (typeof msg.tabId !== "number" || typeof msg.method !== "string") return;
      try {
        const result = await debuggerSend({ tabId: msg.tabId }, msg.method, msg.params);
        post({ op: "ext-cdp-res", reqId: msg.reqId, result: result ?? null });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({ op: "ext-cdp-err", reqId: msg.reqId, message });
      }
      return;
    }
    default:
      return;
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (typeof source.tabId === "number") {
    post({ op: "event", tabId: source.tabId, method, params: params ?? {} });
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (typeof source.tabId === "number") {
    post({ op: "browser-detached", tabId: source.tabId });
  }
});

/** Hub URL from chrome.storage (token + optional host set via the popup); null
 *  until a token exists — the hub rejects tokenless upgrades, so dialing
 *  without one is pure noise (the confusing empty-token request in issue #1
 *  reports). Host defaults to loopback; set hubHost to the machine's LAN IP
 *  when a VPN kill-switch blocks Brave's loopback sockets. */
async function hubUrl(): Promise<string | null> {
  const stored = await chrome.storage.local.get(["hubToken", "hubHost", "hubPort"]);
  const token = typeof stored.hubToken === "string" ? stored.hubToken.trim() : "";
  if (token === "") return null;
  const host = typeof stored.hubHost === "string" && stored.hubHost.trim() !== "" ? stored.hubHost.trim() : "127.0.0.1";
  const port = typeof stored.hubPort === "number" && stored.hubPort > 0 ? stored.hubPort : 9223;
  /* Token-free URL on purpose: this worker answers the hub's challenge with
     HMAC-SHA256(nonce, token) — the secret never appears in a URL. The port
     is configurable to match REDHAND_BRIDGE_PORT on the server. */
  return `ws://${host}:${port}/?role=extension`;
}

/** Answer the hub's challenge: HMAC-SHA256(nonce, token) as lowercase hex —
 *  byte-identical to the hub's computeHubHmac. */
async function answerChallenge(nonce: string): Promise<void> {
  const stored = await chrome.storage.local.get(["hubToken"]);
  const token = typeof stored.hubToken === "string" ? stored.hubToken.trim() : "";
  if (token === "") {
    ws?.close(4402, "no token");
    return;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(nonce));
  const hmac = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
  post({ op: "hello", role: "extension", hmac });
}

async function connectLoop(): Promise<void> {
  if (ws !== null) return; // already connected or connecting
  const url = await hubUrl();
  if (url === null) return; // no token yet — storage.onChanged starts the loop
  const socket = new WebSocket(url);
  ws = socket;
  socket.onopen = () => {
    startPing();
  };
  socket.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as HubMessage;
      if (msg.op === "challenge" && typeof msg.nonce === "string") {
        void answerChallenge(msg.nonce);
        return;
      }
      if (msg.op === "auth-ok" && typeof msg.serverVersion === "string") {
        void chrome.storage.local.set({ serverVersion: msg.serverVersion });
      }
      void handleHubMessage(msg);
    } catch {
      // non-JSON frame — drop
    }
  };
  socket.onclose = () => {
    ws = null;
    stopPing();
    scheduleReconnect();
  };
  socket.onerror = () => {
    socket.close();
  };
}

function startPing(): void {
  if (pingTimer !== null) return;
  pingTimer = setInterval(() => post({ op: "ping" }), 20_000);
}

function stopPing(): void {
  if (pingTimer !== null) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null || ws !== null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectLoop();
  }, 3000);
}

// A freshly saved pairing token (or hub host/port) takes effect immediately.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const tokenChange = changes["hubToken"];
  const hostChange = changes["hubHost"];
  const portChange = changes["hubPort"];
  if (tokenChange === undefined && hostChange === undefined && portChange === undefined) return;
  if (tokenChange !== undefined && (typeof tokenChange.newValue !== "string" || tokenChange.newValue.trim() === "")) return;
  if (ws !== null) {
    ws.close();
  } else {
    void connectLoop();
  }
});

void connectLoop();

/* MV3 service workers suspend after ~30s idle, which silently kills the
 * reconnect loop: a suspended SW never dials the hub until the user happens
 * to touch the popup. A periodic alarm wakes the worker at least once a
 * minute so the bridge re-attaches to a live hub by itself — this is what
 * makes the pairing survive long gaps between agent sessions. */
chrome.alarms.create("hub-reconnect", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "hub-reconnect" && ws === null) void connectLoop();
});
