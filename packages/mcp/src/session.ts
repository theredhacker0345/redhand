import { z } from "zod";
import {
  CdpClient,
  RedhandError,
  diffSnapshots,
  installExecutor,
  liveRect as coreLiveRect,
  focusElement as coreFocusElement,
  scrollIntoView as coreScrollIntoView,
  selectOption as coreSelectOption,
  snapshot as coreSnapshot,
  renderSnapshot,
  renderPiercing,
  findFields as coreFindFields,
  extract as coreExtract,
  checkAwait as coreCheckAwait,
  domClick as coreDomClick,
  highlight as coreHighlight,
  unhighlight as coreUnhighlight,
  type RedhandElement,
  type SnapshotDiff,
  type SnapshotEnvelope,
  type PiercingReport,
  type ExtractResult,
  type CheckAwaitResult,
  type Rect,
  type TargetInfo,
} from "@redhand/core";
import { Rng, cadence, dwell, mousePath, type Point } from "@redhand/humanize";
import { computeHubHmac } from "./bridge-hub.js";
import type { PreludeTransport } from "@redhand/core";

/**
 * BrowserSession — one attached tab of the user's real browser.
 * Wires the CDP client, the in-page executor and the humanize engine into
 * the high-level operations the MCP tools expose.
 */

export type HumanizeMode = "ghost" | "natural" | "fast";

export interface NetworkEntry {
  ts: number;
  requestId: string;
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
}

export interface ConsoleEntry {
  ts: number;
  level: string;
  text: string;
}

export interface DownloadEntry {
  ts: number;
  guid: string;
  state: "started" | "inProgress" | "completed" | "canceled" | string;
  filename?: string;
  url: string;
  receivedBytes?: number;
  totalBytes?: number;
}

const networkRequestSchema = z.object({
  requestId: z.string(),
  request: z.object({ url: z.string(), method: z.string() }),
});
const networkResponseSchema = z.object({
  requestId: z.string(),
  response: z.object({ status: z.number(), mimeType: z.string() }),
});
const screenshotSchema = z.object({ data: z.string().min(1) });
const consoleCallSchema = z.object({
  type: z.string(),
  args: z
    .array(
      z
        .object({
          type: z.string().optional(),
          value: z.unknown().optional(),
          description: z.string().optional(),
        })
        .passthrough(),
    )
    .default([]),
});
const exceptionThrownSchema = z.object({
  exceptionDetails: z.object({
    text: z.string(),
    exception: z.object({ description: z.string().optional() }).optional(),
  }),
});
const downloadWillBeginSchema = z.object({
  guid: z.string(),
  suggestedFilename: z.string(),
  url: z.string(),
});
const downloadProgressSchema = z.object({
  guid: z.string(),
  state: z.string(),
  receivedBytes: z.number().optional(),
  totalBytes: z.number().optional(),
});

/** Credential-looking query parameter names — values get masked in URLs.
 *  Boundary-anchored so sortkey/cachekey survive and api_key/token/otp do
 *  not; `key` alone is deliberately absent (sortkey, cachekey, pagekey). */
const CRED_PARAM = /(^|[-_])(access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|apikey|secret|client[-_]?secret|signature|sig|password|passwd|pwd|session[-_]?id|sessionid|sid|auth|auth[-_]?token|user[-_]?token|authorization|jsessionid|jwt|nonce|credential|csrf|otp|token)([-_]|$)/i;
const SECRET_SHAPE =
  /ghp_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ya29\.[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]{8,})?|-----BEGIN [A-Z ]+-----[\s\S]{0,400}/g;

/** Mask credential query params in a URL (display + ingestion). */
export function scrubUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (CRED_PARAM.test(key)) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString().slice(0, 300);
  } catch {
    return url.slice(0, 300);
  }
}

/** Replace secret-shaped values in any text bound for the LLM context. */
export function scrubSecrets(text: string): string {
  return text.replace(SECRET_SHAPE, "[REDACTED]");
}

const challengeFrameSchema = z.object({ op: z.string(), nonce: z.string() });
const authOkFrameSchema = z.object({ op: z.string() });

/**
 * The agent side of the bridge hub's HMAC handshake: the hub sends
 * {op:"challenge", nonce}, the agent answers {op:"hello", role:"agent",
 * hmac}, the hub acknowledges with {op:"auth-ok"}. Exported for tests and
 * for any embedding that dials the hub directly over CdpClient.
 */
export function hubHandshakePrelude(token: string): (transport: PreludeTransport) => Promise<void> {
  return async (transport) => {
    const challenge = challengeFrameSchema.parse(JSON.parse(await transport.receive()));
    if (challenge.op !== "challenge") {
      throw new RedhandError("VALIDATION", "hub did not send a handshake challenge");
    }
    transport.send({ op: "hello", role: "agent", hmac: computeHubHmac(challenge.nonce, token) });
    /* The hub re-sends the same challenge every second until it PROCESSES
       the hello — a delayed hello can see a retransmit land right after
       it. Wait for auth-ok, skipping re-sent challenges; a close (4401
       reject) surfaces as a prelude failure via the prelude's close
       handling in core. */
    for (;;) {
      const ack = authOkFrameSchema.parse(JSON.parse(await transport.receive()));
      if (ack.op === "auth-ok") {
        return;
      }
      if (ack.op !== "challenge") {
        throw new RedhandError("VALIDATION", "hub rejected the pairing token");
      }
    }
  };
}

const KEY_CODES: Record<string, { key: string; code: string; vk: number }> = {
  enter: { key: "Enter", code: "Enter", vk: 13 },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  space: { key: " ", code: "Space", vk: 32 },
};

const MODIFIER_BITS: Record<string, number> = { ctrl: 2, alt: 1, shift: 4, meta: 8 };

/** Parse "ctrl+shift+a" into a key spec + CDP modifier bitmask. */
export function parseKeySpec(spec: string): {
  key: string;
  code: string;
  vk: number;
  modifiers: number;
  text?: string;
} {
  const parts = spec.toLowerCase().split("+");
  const mods = parts.filter((p) => p in MODIFIER_BITS);
  const base = parts.filter((p) => !(p in MODIFIER_BITS)).join("");
  let key: string;
  let code: string;
  let vk: number;
  let text: string | undefined;
  if (KEY_CODES[base]) {
    ({ key, code, vk } = KEY_CODES[base]);
  } else if (base.length === 1) {
    key = base.toUpperCase();
    code = /[a-z]/i.test(base) ? `Key${base.toUpperCase()}` : base;
    vk = base.toUpperCase().charCodeAt(0);
    text = base;
  } else if (/^f\d{1,2}$/.test(base)) {
    key = base.toUpperCase();
    code = base.toUpperCase();
    vk = 112 + Number(base.slice(1)) - 1;
  } else {
    throw new RedhandError("VALIDATION", `Unknown key "${base}"`, { spec });
  }
  let modifiers = 0;
  for (const m of mods) {
    modifiers |= MODIFIER_BITS[m] ?? 0;
  }
  return { key, code, vk, modifiers, text };
}

/* Cross-tab toast styling — module constants keep broadcastToast under the
   40-line function cap; the strings are static, never page-controlled. */
const TOAST_STYLE =
  "position:fixed;bottom:16px;right:16px;z-index:2147483647;display:flex;align-items:center;" +
  "gap:9px;padding:9px 14px 9px 12px;border-radius:4px;border:1px solid rgba(255,59,78,.45);" +
  "border-left:3px solid #FF3B4E;box-shadow:0 8px 28px rgba(0,0,0,.55);pointer-events:none;" +
  "max-width:400px;opacity:0;transform:translateY(8px);" +
  "transition:opacity .25s ease,transform .25s ease;background:rgba(11,14,20,.92);color:#E6E9EF;" +
  "font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px";
const TOAST_PULSE_STYLE = "width:8px;height:8px;border-radius:50%;background:#FF3B4E;flex:0 0 auto";

const MAX_NETWORK_BUFFER = 1000;
const MAX_CONSOLE_BUFFER = 1000;
const MAX_DOWNLOAD_BUFFER = 200;
/** Per-input-event timeout: background/occluded tabs can stall trusted
 *  input dispatch indefinitely — fail fast into the DOM-level fallback. */
const DEFAULT_INPUT_TIMEOUT_MS = 8_000;

export interface BrowserSessionOptions {
  /** Per-input-event timeout override (tests shrink this). */
  inputTimeoutMs?: number;
  /** Cap for the Page.loadEventFired wait after navigate (tests shrink this). */
  loadEventTimeoutMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Live tag of an indexed element ("" when absent). */
async function session_tagOf(cdp: CdpClient, sessionId: string, index: number): Promise<string | null> {
  const raw = await cdp.evaluate(sessionId, `__redhand.tagOf(${index})`);
  const value = (raw.result.value as string | undefined) ?? null;
  return value;
}

export class BrowserSession {
  private readonly cdp: CdpClient;
  private sessionId: string | null = null;
  private primaryTargetId: string | null = null;
  private primaryTitle = "a tab";
  private readonly networkBuffer: NetworkEntry[] = [];
  private readonly consoleBuffer: ConsoleEntry[] = [];
  private readonly downloadBuffer: DownloadEntry[] = [];
  private downloadsAvailable = false;
  private cursor: Point | null = null;
  private readonly rng: Rng = new Rng();
  private readonly inputTimeoutMs: number;
  private readonly loadEventTimeoutMs: number;
  /** Lazily-attached sessions for OTHER page tabs (toast broadcast). */
  private readonly sideSessions = new Map<string, string>();
  /** Executor reinstalls since the last successful snapshot — three in a row
   *  means the page is actively fighting the executor, not just navigating. */
  private reinstallBudget = 3;

  private constructor(cdp: CdpClient, options: BrowserSessionOptions = {}) {
    this.cdp = cdp;
    this.inputTimeoutMs = options.inputTimeoutMs ?? DEFAULT_INPUT_TIMEOUT_MS;
    this.loadEventTimeoutMs = options.loadEventTimeoutMs ?? 8_000;
  }

  /** Test/embedding entry point — wrap an already-connected client. */
  static fromClient(cdp: CdpClient, options: BrowserSessionOptions = {}): BrowserSession {
    return new BrowserSession(cdp, options);
  }

/** Discover the local CDP endpoint and connect. Attachment is lazy: the
 *  first tab-scoped tool attaches (see ensureAttached), so pure tab
 *  management (listing, switching) never grabs a tab the user is using.
 *  `token` opts into the bridge hub's HMAC challenge-response: the hub
 *  challenges, the agent answers, then CDP traffic flows — the token never
 *  rides a URL. */
  static async connect(opts: { port?: number; host?: string; wsUrl?: string; token?: string } = {}): Promise<BrowserSession> {
    const wsUrl = opts.wsUrl ?? (await CdpClient.discover(opts.port ?? 9222, opts.host ?? "127.0.0.1")).wsUrl;
    const cdp = await CdpClient.connect(wsUrl, opts.token ? { prelude: hubHandshakePrelude(opts.token) } : {});
    return new BrowserSession(cdp);
  }

  /** Attach to a page tab if nothing is attached yet. Prefers the tab the
   *  user is actively looking at (the bridge reports focus), so a first
   *  snapshot operates on what the user sees — never silently on whichever
   *  tab happens to be first in the strip. Over CDP there is no focus
   *  signal, so the first page tab remains the fallback. */
  async ensureAttached(): Promise<void> {
    if (this.sessionId !== null) return;
    const targets = await this.tabs();
    const active = targets.find((t) => t.type === "page" && t.active === true);
    const chosen = active ?? targets.find((t) => t.type === "page");
    if (chosen) {
      await this.attachToTab(chosen.targetId);
    }
  }

  /** List browser page targets (titles/urls scrubbed + truncated). */
  async tabs(): Promise<TargetInfo[]> {
    const all = await this.cdp.getTargets();
    return all
      .filter((t) => t.type === "page")
      .map((t) => ({
        ...t,
        title: t.title?.slice(0, 120),
        url: t.url ? scrubUrl(t.url) : t.url,
      }));
  }

  /** Open a new tab with the given URL and attach to it. */
  async createTab(url: string): Promise<TargetInfo> {
    const created = await this.cdp.send("Target.createTarget", { url }, { schema: z.object({ targetId: z.string() }) });
    await this.attachToTab(created.targetId);
    const tabs = await this.tabs();
    const createdTab = tabs.find((t) => t.targetId === created.targetId);
    return createdTab ?? { targetId: created.targetId, type: "page" };
  }

  /** Navigate the attached tab to a URL and wait for the document to settle.
   *  Waits for Page.loadEventFired (subscribed before the navigate so the
   *  event cannot be missed) instead of a fixed sleep; pages that never
   *  fire it within the cap fall back to the mutation-quiet settle alone. */
  async navigate(url: string): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const loaded = this.nextEvent("Page.loadEventFired", this.sessionId, this.loadEventTimeoutMs);
    await this.cdp.send("Page.navigate", { url }, { sessionId: this.sessionId });
    await loaded;
    await this.waitSettled();
    await this.ensureExecutor();
    const host = new URL(url).hostname;
    this.primaryTitle = host;
    await this.announce("viewed");
    void this.broadcastToast(`opening ${host}`).catch(() => undefined);
  }

  /** Resolve true on the next CDP event for this session, false on timeout. */
  private nextEvent(event: string, sessionId: string, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
      const off = this.cdp.on(
        event,
        () => {
          clearTimeout(timer);
          off();
          resolve(true);
        },
        sessionId,
      );
    });
  }

  /** Attach to a page target, enable domains, and install the executor. */
  async attachToTab(targetId: string): Promise<void> {
    this.sessionId = await this.cdp.attachToTarget(targetId);
    this.primaryTargetId = targetId;
    const tabs = await this.tabs();
    this.primaryTitle = tabs.find((t) => t.targetId === targetId)?.title?.slice(0, 48) ?? "a tab";
    await this.cdp.send("Page.enable", {}, { sessionId: this.sessionId });
    await this.cdp.send("Network.enable", {}, { sessionId: this.sessionId });
    await this.cdp.send("Runtime.enable", {}, { sessionId: this.sessionId });
    this.bindNetworkHandlers(this.sessionId);
    this.bindConsoleHandlers(this.sessionId);
    await this.enableDownloads();
    await this.ensureExecutor();
  }

  /**
   * Show a toast on the tab the user is CURRENTLY looking at (any visible
   * page tab other than the one being operated). Self-contained script —
   * works on tabs where the full executor was never installed. Heartbeat:
   * every action re-invokes; the toast stays up during active work.
   */
  async broadcastToast(line1: string, line2?: string): Promise<void> {
    if (this.sessionId === null) return;
    /* Page-controlled strings travel as a JSON payload, not by interpolation:
       JSON.stringify escapes every quote and backslash, so a tab title can
       neither break the script nor reach a code position. The text lands via
       textContent only — DOM APIs, safe on Trusted Types pages. */
    const payload = JSON.stringify([line1.slice(0, 60), (line2 ?? this.primaryTitle).slice(0, 60)]);
    const toastScript =
      `(function(){var d=${payload};if(document.visibilityState!=='visible')return;` +
      `var r=document.body||document.documentElement;if(!r)return;` +
      `var T='redhand-tab-toast';var el=document.getElementById(T);` +
      `if(!el){el=document.createElement('div');el.id=T;` +
      `el.setAttribute('style','${TOAST_STYLE}');` +
      `var p=document.createElement('span');` +
      `p.setAttribute('style','${TOAST_PULSE_STYLE}');` +
      `var b=document.createElement('div');` +
      `var t1=document.createElement('div');t1.className='rh-t1';` +
      `var t2=document.createElement('div');t2.className='rh-t2';` +
      `t2.setAttribute('style','color:#8B93A5;margin-top:2px');` +
      `b.appendChild(t1);b.appendChild(t2);el.appendChild(p);el.appendChild(b);` +
      `r.appendChild(el);}` +
      `el.querySelector('.rh-t1').textContent=d[0];` +
      `el.querySelector('.rh-t2').textContent=d[1];` +
      `el.style.opacity='1';el.style.transform='translateY(0)';` +
      `if(el.__t){clearTimeout(el.__t)}el.__t=setTimeout(function(){el.style.opacity='0';` +
      `el.style.transform='translateY(8px)'},9000)})()`;
    const targets = await this.tabs();
    for (const target of targets) {
      if (target.targetId === this.primaryTargetId) continue;
      let sid = this.sideSessions.get(target.targetId);
      if (sid === undefined) {
        try {
          sid = await this.cdp.attachToTarget(target.targetId);
          this.sideSessions.set(target.targetId, sid);
        } catch {
          continue;
        }
      }
      await this.cdp.evaluate(sid, toastScript).catch(() => undefined);
    }
  }

  /** Element text from the last snapshot — used for human-readable action labels. */
  private labelFor(index: number): string {
    const el = this.lastSnapshot.find((e) => e.index === index);
    const text = el?.text ?? el?.ariaLabel ?? el?.placeholder ?? "";
    return text.slice(0, 30) || `<${el?.tag ?? "element"}>`;
  }

  /** Fire the in-page announce() for the operated tab (self-gated on visibility). */
  private async announce(kind: "viewed" | "watching"): Promise<void> {
    if (this.sessionId === null) return;
    await this.cdp.evaluate(this.sessionId, `__redhand.announce('${kind}')`).catch(() => undefined);
  }

  private bindNetworkHandlers(sessionId: string): void {
    this.cdp.on(
      "Network.requestWillBeSent",
      (raw, sid) => {
        if (sid !== sessionId) return;
        const p = networkRequestSchema.parse(raw);
        this.pushNetwork({ ts: Date.now(), requestId: p.requestId, method: p.request.method, url: p.request.url });
      },
      sessionId,
    );
    this.cdp.on(
      "Network.responseReceived",
      (raw, sid) => {
        if (sid !== sessionId) return;
        const p = networkResponseSchema.parse(raw);
        const entry = this.networkBuffer.findLast((e) => e.requestId === p.requestId);
        if (entry) {
          entry.status = p.response.status;
          entry.resourceType = p.response.mimeType;
        }
      },
      sessionId,
    );
  }

  private pushNetwork(entry: NetworkEntry): void {
    entry.url = scrubUrl(entry.url);
    this.networkBuffer.push(entry);
    if (this.networkBuffer.length > MAX_NETWORK_BUFFER) {
      this.networkBuffer.splice(0, this.networkBuffer.length - MAX_NETWORK_BUFFER);
    }
  }

  private bindConsoleHandlers(sessionId: string): void {
    this.cdp.on(
      "Runtime.consoleAPICalled",
      (raw, sid) => {
        if (sid !== sessionId) return;
        const p = consoleCallSchema.parse(raw);
        const text = p.args
          .map((a) => String(a.value ?? a.description ?? ""))
          .join(" ")
          .slice(0, 500);
        this.pushConsole({ ts: Date.now(), level: p.type, text: scrubSecrets(text) });
      },
      sessionId,
    );
    this.cdp.on(
      "Runtime.exceptionThrown",
      (raw, sid) => {
        if (sid !== sessionId) return;
        const p = exceptionThrownSchema.parse(raw);
        const text = (p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).slice(0, 500);
        this.pushConsole({ ts: Date.now(), level: "pageerror", text: scrubSecrets(text) });
      },
      sessionId,
    );
  }

  private pushConsole(entry: ConsoleEntry): void {
    this.consoleBuffer.push(entry);
    if (this.consoleBuffer.length > MAX_CONSOLE_BUFFER) {
      this.consoleBuffer.splice(0, this.consoleBuffer.length - MAX_CONSOLE_BUFFER);
    }
  }

  /**
   * Enable browser-level download events. Browser.* commands only exist on a
   * real browser-level CDP connection — the bridge relays target-scoped
   * chrome.debugger only, so failure here is non-fatal and reported honestly.
   */
  private async enableDownloads(): Promise<void> {
    try {
      /* Browser.enable no longer exists in modern Chromium — download events
         ride on setDownloadBehavior(eventsEnabled) alone. */
      await this.cdp.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });
      this.cdp.on("Browser.downloadWillBegin", (raw) => {
        const p = downloadWillBeginSchema.parse(raw);
        this.pushDownload({ ts: Date.now(), guid: p.guid, state: "started", filename: p.suggestedFilename, url: scrubUrl(p.url) });
      });
      this.cdp.on("Browser.downloadProgress", (raw) => {
        const p = downloadProgressSchema.parse(raw);
        const entry = this.downloadBuffer.findLast((e) => e.guid === p.guid);
        if (entry) {
          entry.state = p.state;
          if (p.receivedBytes !== undefined) entry.receivedBytes = p.receivedBytes;
          if (p.totalBytes !== undefined) entry.totalBytes = p.totalBytes;
        } else {
          this.pushDownload({ ts: Date.now(), guid: p.guid, state: p.state, url: "" });
        }
      });
      this.downloadsAvailable = true;
    } catch {
      this.downloadsAvailable = false;
    }
  }

  private pushDownload(entry: DownloadEntry): void {
    this.downloadBuffer.push(entry);
    if (this.downloadBuffer.length > MAX_DOWNLOAD_BUFFER) {
      this.downloadBuffer.splice(0, this.downloadBuffer.length - MAX_DOWNLOAD_BUFFER);
    }
  }

  private async ensureExecutor(): Promise<void> {
    if (this.sessionId === null) {
      throw new RedhandError("NOT_ATTACHED", "No tab attached");
    }
    await installExecutor(this.cdp, this.sessionId);
  }

  /** Indexed snapshot of interactive elements, rendered for LLM consumption. */
  async snapshot(): Promise<{
    elements: RedhandElement[];
    rendered: string;
    diff: SnapshotDiff | null;
    piercing: PiercingReport;
  }> {
    if (this.sessionId === null) {
      throw new RedhandError("NOT_ATTACHED", "No tab attached");
    }
    let envelope: SnapshotEnvelope;
    try {
      envelope = await coreSnapshot(this.cdp, this.sessionId);
    } catch (err) {
      // Navigation replaces the document and clears the executor — reinstall,
      // but bound the retries: repeated failure means the page is hostile.
      if (err instanceof RedhandError && (err.code === "PROTOCOL_ERROR" || err.code === "VALIDATION")) {
        if (this.reinstallBudget-- <= 0) {
          throw new RedhandError(
            "TAMPERING",
            "Executor integrity checks failed repeatedly on this tab — page is likely tampering with __redhand; operate elsewhere or detach",
          );
        }
        await this.ensureExecutor();
        envelope = await coreSnapshot(this.cdp, this.sessionId);
      } else {
        throw err;
      }
    }
    const tampered = (await this.evaluate("window.__redhand && window.__redhand.isTampered ? window.__redhand.isTampered() : false")) === true;
    if (tampered) {
      throw new RedhandError("TAMPERING", "Page locked or replaced the redhand executor API — snapshot cannot be trusted");
    }
    this.reinstallBudget = 3;
    const elements = envelope.elements;
    if (envelope.tampered) {
      throw new RedhandError("TAMPERING", "Page locked or replaced the redhand executor API — snapshot cannot be trusted");
    }
    const diff = diffSnapshots(this.lastSnapshot, elements);
    this.lastSnapshot = elements;
    void this.broadcastToast(`viewing: ${this.primaryTitle}`).catch(() => undefined);
    const rendered = `${renderSnapshot(elements)}\n== PIERCING == ${renderPiercing(envelope.piercing)}`;
    return { elements, rendered, diff, piercing: envelope.piercing };
  }

  private lastSnapshot: RedhandElement[] = [];

  private async dispatchMousePath(path: Array<{ x: number; y: number; delayMs: number }>): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    // Animate the visible redhand cursor along the same path client-side
    // (fire-and-forget — the real CDP events below are the trusted timeline).
    await this.cdp.evaluate(
      this.sessionId,
      `__redhand.animatePath(${JSON.stringify(path.map((p) => [p.x, p.y, p.delayMs]))})`,
    );
    for (const pt of path) {
      await sleep(pt.delayMs);
      await this.cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: pt.x, y: pt.y, buttons: 0 },
        { sessionId: this.sessionId, timeoutMs: this.inputTimeoutMs },
      );
      this.cursor = { x: pt.x, y: pt.y };
    }
  }

  private async pressAndRelease(point: Point): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await sleep(dwell(this.rng));
    await this.cdp.evaluate(this.sessionId, `__redhand.cursorClick(${point.x}, ${point.y})`);
    await this.cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 },
      { sessionId: this.sessionId, timeoutMs: this.inputTimeoutMs },
    );
    await sleep(this.rng.int(30, 80));
    await this.cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 },
      { sessionId: this.sessionId, timeoutMs: this.inputTimeoutMs },
    );
    this.cursor = point;
  }

  private async moveTo(i: number, mode: HumanizeMode): Promise<Point> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await coreScrollIntoView(this.cdp, this.sessionId, i);
    const rect = await coreLiveRect(this.cdp, this.sessionId, i);
    if (rect === null) {
      throw new RedhandError("NOT_ATTACHED", `Element index ${i} no longer exists — take a new snapshot`);
    }
    // Tamper check: the live element's tag must match the snapshot's tag.
    // A page reassigning what index i points to (data-redhand-id games,
    // __redhand poisoning) gets surfaced instead of clicked.
    const snapEl = this.lastSnapshot.find((e) => e.index === i);
    const liveTag = (await session_tagOf(this.cdp, this.sessionId, i)) ?? "";
    if (snapEl && liveTag && liveTag !== snapEl.tag) {
      throw new RedhandError(
        "TAMPERING",
        `Element ${i} changed identity (snapshot tag <${snapEl.tag}>, live tag <${liveTag}>) — page may be tampering; take a new snapshot`,
      );
    }
    const center: Point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    if (mode === "fast") {
      await this.dispatchMousePath([{ x: center.x, y: center.y, delayMs: 0 }]);
      return center;
    }
    const from: Point = this.cursor ?? { x: Math.max(center.x - 120, 5), y: Math.max(center.y - 90, 5) };
    const path = mousePath(from, center, { rng: this.rng, overshootChance: mode === "ghost" ? 0.2 : 0.15 });
    await this.dispatchMousePath(path);
    return center;
  }

  /**
   * Click an indexed element with the requested humanize mode. When trusted
   * input dispatch times out (tab occluded or in a background window), the
   * click falls back to a DOM-level event and says so — the state-after
   * still tells the agent whether the click landed.
   */
  async click(index: number, mode: HumanizeMode = "natural"): Promise<{ point: Point | null; via: "input" | "dom"; warning?: string }> {
    try {
      const point = await this.moveTo(index, mode);
      await this.pressAndRelease(point);
      await this.announce("watching");
      void this.broadcastToast(`clicking "${this.labelFor(index)}"`, `in: ${this.primaryTitle}`).catch(() => undefined);
      return { point, via: "input" };
    } catch (err) {
      if (!(err instanceof RedhandError) || err.code !== "TIMEOUT") {
        throw err;
      }
      if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
      const dom = await coreDomClick(this.cdp, this.sessionId, index);
      if (!dom.ok) {
        throw new RedhandError("PROTOCOL_ERROR", `DOM-level fallback click failed: ${dom.error ?? "unknown"}`, dom);
      }
      return {
        point: null,
        via: "dom",
        warning:
          "trusted input dispatch timed out (tab likely occluded or in a background window) — clicked at the DOM level instead (isTrusted=false); verify the effect in the state-after",
      };
    }
  }

  /** Hover an indexed element (move without pressing). */
  async hover(index: number, mode: HumanizeMode = "natural"): Promise<{ point: Point }> {
    const point = await this.moveTo(index, mode);
    return { point };
  }

  /** Type text into an indexed field with the requested humanize mode. */
  async type(index: number, text: string, mode: HumanizeMode = "natural"): Promise<{ chars: number }> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await this.moveTo(index, mode);
    await coreFocusElement(this.cdp, this.sessionId, index);
    if (mode === "ghost") {
      const steps = cadence(text, { typoProbability: 0.08, rng: this.rng });
      for (const step of steps) {
        await sleep(step.delayMs);
        if (step.kind === "char") {
          await this.cdp.send("Input.insertText", { text: step.char }, { sessionId: this.sessionId });
        } else if (step.kind === "erase") {
          await this.pressKey("backspace");
        }
      }
      return { chars: text.length };
    }
    await this.cdp.send("Input.insertText", { text }, { sessionId: this.sessionId });
    await this.announce("watching");
    void this.broadcastToast(`typing into "${this.labelFor(index)}"`, `in: ${this.primaryTitle}`).catch(() => undefined);
    return { chars: text.length };
  }

  /** Press a key or combo: "enter", "ctrl+a", "ctrl+shift+t", "escape", "f5", ... */
  async pressKey(specName: string): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const parsed = parseKeySpec(specName);
    await this.cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "rawKeyDown",
        key: parsed.key,
        code: parsed.code,
        windowsVirtualKeyCode: parsed.vk,
        modifiers: parsed.modifiers,
        text: parsed.text,
      },
      { sessionId: this.sessionId },
    );
    await this.cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyUp",
        key: parsed.key,
        code: parsed.code,
        windowsVirtualKeyCode: parsed.vk,
        modifiers: parsed.modifiers,
      },
      { sessionId: this.sessionId },
    );
    await this.announce("watching");
    void this.broadcastToast(`pressing ${parsed.key}`, `in: ${this.primaryTitle}`).catch(() => undefined);
  }

  /** Scroll the page at the current cursor position. */
  async scroll(direction: "up" | "down", amount = 3): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const deltaY = direction === "down" ? amount * 120 : -amount * 120;
    const at = this.cursor ?? { x: 400, y: 300 };
    await this.cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY },
      { sessionId: this.sessionId },
    );
  }

  /** Select an option on an indexed <select>. */
  async select(index: number, value: string): Promise<boolean> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    return coreSelectOption(this.cdp, this.sessionId, index, value);
  }

  /**
   * Fill many form fields in one call. Fields match by associated label,
   * aria-label, name, id, placeholder, or explicit index (executor-side
   * matching over the pierced tree); values go in through the humanize
   * typing dial. Returns per-field status.
   */
  async fill(
    requests: Array<{ index?: number; field?: string; value: string }>,
    mode: HumanizeMode = "natural",
  ): Promise<{ results: Array<Record<string, unknown>> }> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await this.snapshot();
    const found = await coreFindFields(this.cdp, this.sessionId, requests);
    const results: Array<Record<string, unknown>> = [];
    for (const match of found.matches) {
      if (!match.ok || match.index === undefined) {
        results.push({ request: match.request, ok: false, error: match.error ?? "not matched" });
        continue;
      }
      const request = requests[match.request];
      const value = request?.value ?? "";
      try {
        if (match.tag === "select") {
          const ok = await this.select(match.index, value);
          results.push({
            request: match.request,
            ok,
            index: match.index,
            matchedBy: match.matchedBy,
            action: ok ? "selected" : "option not found",
          });
        } else if (match.fieldType === "checkbox") {
          const want = /^(true|on|yes|1)$/i.test(value.trim());
          const is = match.checked === true;
          if (want !== is) {
            await this.click(match.index, mode);
          }
          results.push({
            request: match.request,
            ok: true,
            index: match.index,
            matchedBy: match.matchedBy,
            action: want === is ? `already-${is ? "checked" : "unchecked"}` : want ? "checked" : "unchecked",
          });
        } else if (match.fieldType === "radio") {
          await this.click(match.index, mode);
          results.push({ request: match.request, ok: true, index: match.index, matchedBy: match.matchedBy, action: "selected" });
        } else {
          const typed = await this.type(match.index, value, mode);
          results.push({ request: match.request, ok: true, index: match.index, matchedBy: match.matchedBy, action: "typed", chars: typed.chars });
        }
      } catch (err) {
        results.push({
          request: match.request,
          ok: false,
          index: match.index,
          error: err instanceof RedhandError ? `${err.code}: ${err.message}` : String(err),
        });
      }
    }
    return { results };
  }

  /**
   * Wait for a condition: text present/gone, selector count, URL fragment.
   * Polls the executor's pierced view; typed TIMEOUT on expiry.
   */
  async waitFor(
    spec: { text?: string; gone?: string; selector?: string; count?: number; urlContains?: string },
    timeoutMs = 10_000,
  ): Promise<{ met: true; elapsedMs: number; selectorCount?: number; url?: string }> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const started = Date.now();
    const deadline = started + timeoutMs;
    let reinstalls = 3;
    for (;;) {
      let last: CheckAwaitResult;
      try {
        last = await coreCheckAwait(this.cdp, this.sessionId, spec);
      } catch (err) {
        // Navigation mid-wait replaces the document — reinstall like the
        // snapshot path does, then keep polling within the same deadline.
        if (err instanceof RedhandError && err.code === "VALIDATION") {
          /* Navigation mid-wait replaces the document — reinstall like the
             snapshot path does, then keep polling within the same deadline.
             waitFor keeps its own per-call allowance: a navigation-heavy
             await must not drain the snapshot path's shared budget. */
          if (reinstalls-- <= 0) {
            throw new RedhandError("TIMEOUT", `condition not met within ${timeoutMs}ms`, { spec, note: "executor kept failing after repeated reinstalls" });
          }
          await this.ensureExecutor();
          if (Date.now() >= deadline) {
            throw new RedhandError("TIMEOUT", `condition not met within ${timeoutMs}ms`, { spec, note: "executor reinstalled after navigation; deadline expired" });
          }
          continue;
        }
        throw err;
      }
      const urlOk = spec.urlContains === undefined || last.url.includes(spec.urlContains);
      const textOk = spec.text === undefined || last.textPresent === true;
      const goneOk = spec.gone === undefined || last.textGone === true;
      const selectorOk = spec.selector === undefined || (last.selectorCount ?? 0) >= (spec.count ?? 1);
      if (urlOk && textOk && goneOk && selectorOk) {
        return { met: true, elapsedMs: Date.now() - started, selectorCount: last.selectorCount, url: last.url };
      }
      if (Date.now() >= deadline) {
        throw new RedhandError("TIMEOUT", `condition not met within ${timeoutMs}ms`, { spec, lastState: last });
      }
      await sleep(250);
    }
  }

  /** Structured extraction: tables to header-keyed rows, cards to field maps. */
  async extract(spec: { selector?: string; anchorIndex?: number; limit?: number }): Promise<ExtractResult> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    return coreExtract(this.cdp, this.sessionId, spec);
  }

  /** Insert trusted text at the currently focused element (CDP Input domain). */
  async insertTextAtFocus(text: string): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await this.cdp.send("Input.insertText", { text }, { sessionId: this.sessionId });
  }

  /** Evaluate JS in the page; results are scrubbed for secret-shaped values. */
  async evaluate(expression: string): Promise<unknown> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const raw = await this.cdp.evaluate(this.sessionId, expression, true);
    if (raw.exceptionDetails) {
      const desc = scrubSecrets(raw.exceptionDetails.exception?.description ?? raw.exceptionDetails.text);
      throw new RedhandError("PROTOCOL_ERROR", `Page evaluation failed: ${desc}`, raw.exceptionDetails);
    }
    return raw.result.value;
  }

  /** Capture a PNG screenshot with credential fields masked first.
   *  Options: clip to an indexed element's live rect; draw a temporary
   *  highlight outline around an indexed element before capture. */
  async screenshot(opts: { clipElementIndex?: number; highlightIndex?: number } = {}): Promise<string> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    let clip: Rect | null = null;
    if (opts.clipElementIndex !== undefined) {
      clip = await coreLiveRect(this.cdp, this.sessionId, opts.clipElementIndex);
      if (clip === null) {
        throw new RedhandError("NOT_ATTACHED", `Element index ${opts.clipElementIndex} no longer exists — take a new snapshot`);
      }
    }
    if (opts.highlightIndex !== undefined) {
      await coreHighlight(this.cdp, this.sessionId, opts.highlightIndex).catch(() => undefined);
    }
    /* Fail closed: if masking cannot be applied, refuse to capture rather
       than ship a screenshot that may carry credential pixels. */
    try {
      await this.cdp.evaluate(this.sessionId, "__redhand.maskSecrets()");
    } catch (err) {
      throw new RedhandError(
        "PROTOCOL_ERROR",
        "could not apply screenshot secret masking — refusing to capture an unmasked frame",
        err instanceof Error ? { cause: err.message } : undefined,
      );
    }
    try {
      const params: Record<string, unknown> = { format: "png" };
      if (clip !== null) {
        params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 };
      }
      const result = await this.cdp.send("Page.captureScreenshot", params, { sessionId: this.sessionId, schema: screenshotSchema });
      return result.data;
    } finally {
      await this.cdp.evaluate(this.sessionId, "__redhand.unmask()").catch(() => undefined);
      if (opts.highlightIndex !== undefined) {
        await coreUnhighlight(this.cdp, this.sessionId).catch(() => undefined);
      }
    }
  }

  /**
   * Override the tab's viewport metrics (for crisp high-DPI capture).
   * deviceScaleFactor 2 renders at 2x pixel density; captureScreenshot
   * returns the doubled image and the GIF/assembly downscales to 1x.
   */
  async setViewport(width: number, height: number, deviceScaleFactor: number): Promise<void> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    await this.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor, mobile: false },
      { sessionId: this.sessionId },
    );
  }

  /** Network entries captured since the given timestamp (default: all). */
  network(since?: number): NetworkEntry[] {
    if (since === undefined) {
      return [...this.networkBuffer];
    }
    return this.networkBuffer.filter((e) => e.ts > since);
  }

  /** Console + pageerror entries captured since the given timestamp. */
  console(since?: number): ConsoleEntry[] {
    if (since === undefined) {
      return [...this.consoleBuffer];
    }
    return this.consoleBuffer.filter((e) => e.ts > since);
  }

  /** Download events with availability note (browser-level channel required). */
  downloads(since?: number): { entries: DownloadEntry[]; available: boolean } {
    const entries =
      since === undefined ? [...this.downloadBuffer] : this.downloadBuffer.filter((e) => e.ts > since);
    return { entries, available: this.downloadsAvailable };
  }

  /** Resolve when the page has been mutation-quiet for 450ms (5s cap). */
  async waitSettled(): Promise<boolean> {
    if (this.sessionId === null) throw new RedhandError("NOT_ATTACHED", "No tab attached");
    const expression =
      "(function(){return new Promise(function(res){var t=null;" +
      "var o=new MutationObserver(function(){if(t){clearTimeout(t)}" +
      "t=setTimeout(function(){o.disconnect();res(true)},450)});" +
      "o.observe(document.documentElement,{childList:true,subtree:true,attributes:true});" +
      "setTimeout(function(){o.disconnect();res(true)},5000)})})()";
    const raw = await this.cdp.evaluate(this.sessionId, expression, true);
    return raw.result.value === true;
  }

  /** Detach the current tab session (overlay removed from the page). */
  async detach(): Promise<void> {
    if (this.sessionId !== null) {
      await this.cdp
        .evaluate(this.sessionId, "__redhand.hideOverlay()")
        .catch(() => undefined);
      await this.cdp.detachFromTarget(this.sessionId);
      this.sessionId = null;
    }
  }
}
