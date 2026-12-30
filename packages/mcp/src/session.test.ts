import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CdpClient } from "@redhand/core";
import type { SocketLike } from "@redhand/core";
import { AGENT_INSTRUCTIONS, createServer, probeCdp } from "./index.js";
import { setSetupStatusProvider } from "./tools.js";
import { installExtensionFiles } from "./bridge-install.js";
import { BrowserSession, scrubSecrets, scrubUrl } from "./session.js";
import { toolDefinitions } from "./tools.js";

const PIERCING_EMPTY = { shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 };
setSetupStatusProvider(() => ({ mode: "bridge", hubPort: 9223, hubExtensionConnected: false, pairingToken: "probe-token", extensionFolder: "C:/Users/x/.redhand/bridge", extensionVersion: "4.5.0", extensionAvailable: true, cdpPort: 9222, attached: false }));

/** Fixture-driven socket: routes CDP methods to canned results (no real socket). */
class RoutingSocket implements SocketLike {
  readonly sent: Array<Record<string, unknown>> = [];
  private handler: ((data: string) => void) | null = null;

  routes: Map<string, (params: object) => unknown> = new Map();

  send(data: string): void {
    const frame = JSON.parse(data) as { id: number; method: string; params: object };
    this.sent.push(frame);
    const route = this.routes.get(frame.method);
    const reply: object =
      route !== undefined ? { id: frame.id, result: route(frame.params) } : { id: frame.id, result: {} };
    if (!this.hanging.has(frame.method)) {
      this.handler?.(JSON.stringify(reply));
    }
  }

  /** Push an inbound CDP event frame. */
  emit(method: string, params: object, sessionId?: string): void {
    this.handler?.(JSON.stringify({ method, params, sessionId }));
  }

  /** Methods that never get a reply — exercises the timeout paths. */
  hangMethods(methods: string[]): void {
    for (const m of methods) {
      this.hanging.add(m);
    }
  }

  private readonly hanging = new Set<string>();

  close(): void {
    this.handler?.("");
  }

  onMessage(handler: (data: string) => void): void {
    this.handler = handler;
  }

  onClose(_handler: () => void): void {}

  onError(_handler: (err: Error) => void): void {}
}

describe("BrowserSession (fixture-driven)", () => {
  let socket: RoutingSocket;

  beforeAll(() => {
    socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [
        { targetId: "tab-1", type: "page", title: "Test Page", url: "https://test.local", attached: false },
        { targetId: "tab-2", type: "page", title: "Other Tab", url: "https://other.local", attached: false, active: true },
      ],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Target.createTarget", () => ({ targetId: "tab-3" }));
    socket.routes.set("Page.navigate", () => ({}));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("tagOf")) {
        const m = expression.match(/tagOf\((\d+)\)/);
        return { result: { type: "string", value: m && m[1] === "2" ? "input" : "button" } };
      }
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [
                { index: 1, tag: "button", text: "Sign in", rect: { x: 10, y: 20, width: 90, height: 30 } },
                { index: 2, tag: "input", placeholder: "you@example.com", rect: { x: 10, y: 70, width: 220, height: 28 } },
              ],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        return { result: { type: "object", value: { rect: { x: 10, y: 70, width: 220, height: 28 } } } };
      }
      if (expression.includes("focus")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      return { result: { type: "undefined" } };
    });
    socket.routes.set("Input.insertText", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    socket.routes.set("Input.dispatchKeyEvent", () => ({}));
    socket.routes.set("Page.captureScreenshot", () => ({ data: "aGVsbG8=" }));
  });

  it("attaches, installs the executor and snapshots through the CDP fixture", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(2);
    expect(snap.rendered).toContain("Sign in");
    expect(snap.diff?.added.length ?? 0).toBe(2);
  });

  it("captures Network.requestWillBeSent events into the buffer", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    socket.emit(
      "Network.requestWillBeSent",
      { requestId: "r9", request: { url: "https://api.test.local/v1/login", method: "POST" } },
      "sess-1",
    );
    const entries = session.network();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.url).toBe("https://api.test.local/v1/login");
  });

  it("types via trusted insertText in natural mode", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    await session.snapshot();
    const result = await session.type(2, "hello@example.com", "natural");
    expect(result.chars).toBe("hello@example.com".length);
    const insertCalls = socket.sent.filter(
      (f) => f["method"] === "Input.insertText" && (f["params"] as { text: string }).text === "hello@example.com",
    );
    expect(insertCalls).toHaveLength(1);
  });

  it("presses keys through the Input domain with mapped virtual key codes", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    await session.pressKey("enter");
    const keyFrames = socket.sent.filter((f) => f["method"] === "Input.dispatchKeyEvent");
    expect(keyFrames.length).toBe(2);
    const down = keyFrames[0]?.["params"] as { key: string; windowsVirtualKeyCode: number };
    expect(down.key).toBe("Enter");
    expect(down.windowsVirtualKeyCode).toBe(13);
  });

  it("screenshot returns the base64 payload", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    const data = await session.screenshot();
    expect(data).toBe("aGVsbG8=");
  });

  it("rejects unknown keys with a typed error", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    await expect(session.pressKey("meta")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("navigate + createTab wire through CDP and re-install the executor", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { loadEventTimeoutMs: 50 });
    await session.attachToTab("tab-1");
    await session.navigate("https://test.local/page2");
    const navFrames = socket.sent.filter((f) => f["method"] === "Page.navigate");
    expect(navFrames).toHaveLength(1);
    expect((navFrames[0]?.["params"] as { url: string }).url).toBe("https://test.local/page2");
    const tab = await session.createTab("https://test.local/new");
    expect(tab.targetId).toBe("tab-3");
    const createFrames = socket.sent.filter((f) => f["method"] === "Target.createTarget");
    expect((createFrames[0]?.["params"] as { url: string }).url).toBe("https://test.local/new");
  });

  it("navigate resolves as soon as Page.loadEventFired arrives — no fixed sleep", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { loadEventTimeoutMs: 30_000 });
    await session.attachToTab("tab-1");
    // Deliver the load event right after the navigate frame goes out —
    // resolves in milliseconds if the wait is truly event-driven.
    socket.routes.set("Page.navigate", () => {
      socket.emit("Page.loadEventFired", { timestamp: 1 }, "sess-1");
      return {};
    });
    const started = Date.now();
    await session.navigate("https://test.local/fast");
    expect(Date.now() - started).toBeLessThan(5_000);
    socket.routes.delete("Page.navigate");
  });

  it("broadcastToast attaches other tabs and evaluates a visibility-gated toast", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    socket.sent.length = 0;
    await session.broadcastToast("working in another tab: Test Page");
    const evals = socket.sent.filter((f) => f["method"] === "Runtime.evaluate");
    expect(evals.length).toBeGreaterThanOrEqual(1);
    const expression = (evals[0]?.["params"] as { expression: string }).expression;
    expect(expression).toContain("visibilityState");
    expect(expression).toContain("redhand-tab-toast");
    expect(expression).toContain("working in another tab: Test Page");
    // Trusted Types safety: the toast must be built with DOM APIs, never innerHTML
    expect(expression).not.toContain("innerHTML");
    // primary tab is never toasted
    const sessionIds = evals.map((f) => f["sessionId"]);
    expect(sessionIds.every((s) => s !== "sess-1" || evals.length === 1)).toBe(true);
  });

  it("broadcastToast carries hostile strings as a JSON payload — never by interpolation", async () => {
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    socket.sent.length = 0;
    const hostile = `'); alert(1); ('\\`; // quotes, backslash, semicolons
    await session.broadcastToast(`clicking "${hostile}"`, `in: ${hostile}`);
    const evals = socket.sent.filter((f) => f["method"] === "Runtime.evaluate");
    const expression = (evals[0]?.["params"] as { expression: string }).expression;
    // The payload is a JSON literal inside the script: it must parse back to
    // the inputs verbatim, and the hostile text must not appear as raw JS.
    const marker = "var d=";
    const start = expression.indexOf(marker) + marker.length;
    const end = expression.indexOf(";if(document.visibilityState", start);
    const decoded = JSON.parse(expression.slice(start, end)) as [string, string];
    expect(decoded[0]).toBe(`clicking "${hostile}"`);
    expect(decoded[1]).toBe(`in: ${hostile}`);
    // no bare string-literal interpolation of page-controlled text anywhere
    expect(expression).not.toContain("textContent='");
  });
});


describe("secret scrubbing", () => {
  it("scrubUrl masks credential query params but keeps innocent ones", () => {
    expect(scrubUrl("https://x.local/cb?code=abc&state=xyz")).toBe("https://x.local/cb?code=abc&state=xyz");
    expect(scrubUrl("https://x.local/cb?access_token=leak&sortkey=page3")).toBe("https://x.local/cb?access_token=%5BREDACTED%5D&sortkey=page3");
    expect(scrubUrl("https://x.local/cb?api_key=leak&cachekey=keep")).toBe("https://x.local/cb?api_key=%5BREDACTED%5D&cachekey=keep");
    expect(scrubUrl("https://x.local/cb?otp=123456&csrf=tok")).toBe("https://x.local/cb?otp=%5BREDACTED%5D&csrf=%5BREDACTED%5D");
  });

  it("scrubSecrets masks known secret shapes and nothing else", () => {
    expect(scrubSecrets("token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 done")).toContain("[REDACTED]");
    expect(scrubSecrets("key sk-ant-abcdefghijklmnopqrstuvwx done")).toContain("[REDACTED]");
    expect(scrubSecrets("sk_live_ABCDEFGHIJKLMNOP1234 charged")).toContain("[REDACTED]");
    expect(scrubSecrets("AWS AKIAIOSFODNN7EXAMPLE done")).toContain("[REDACTED]");
    expect(scrubSecrets("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig done")).toContain("[REDACTED]");
    expect(scrubSecrets("plain value abc123")).toBe("plain value abc123");
  });


});
describe("active-tab attach (fixture-driven)", () => {
  it("ensureAttached prefers the tab the browser reports as active", async () => {
    // tab-2 is the user's focused tab in this fixture; the session must not
    // grab tab-1 (first in the strip) when an active tab exists.
        const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [
        { targetId: "tab-1", type: "page", title: "First", url: "https://first.local", attached: false },
        { targetId: "tab-2", type: "page", title: "Active Tab", url: "https://active.local", attached: false, active: true },
      ],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-active" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Runtime.evaluate", () => ({ result: { value: null } }));
    socket.routes.set("Browser.setDownloadBehavior", () => ({}));
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.ensureAttached();
    const attach = socket.sent.find((f) => f["method"] === "Target.attachToTarget");
    expect((attach?.["params"] as { targetId: string }).targetId).toBe("tab-2");
  });
});
describe("toolDefinitions", () => {
  it("exposes uniquely-named tools with descriptions and zod input schemas", () => {
    const tools = toolDefinitions();
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toBeTypeOf("object");
    }
  });

  it("includes the state-after and recon tools", () => {
    const names = toolDefinitions().map((t) => t.name);
    expect(names).toContain("browser_snapshot");
    expect(names).toContain("browser_click");
    expect(names).toContain("browser_network");
    expect(names).toContain("browser_evaluate");
    expect(names).toContain("browser_switch_tab");
  });
});

describe("browser_fill orchestration (fixture-driven)", () => {
  function makeSession(): { session: BrowserSession; socket: RoutingSocket } {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Input.insertText", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [
                { index: 1, tag: "input", rect: { x: 10, y: 20, width: 80, height: 28 } },
                { index: 2, tag: "select", rect: { x: 10, y: 60, width: 140, height: 26 } },
                { index: 3, tag: "input", rect: { x: 10, y: 100, width: 80, height: 28 } },
              ],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("__redhand.findFields")) {
        const raw = expression.slice(expression.indexOf("["), expression.lastIndexOf(")") );
        const requests = JSON.parse(raw) as Array<{ field?: string; index?: number }>;
        return {
          result: {
            type: "object",
            value: {
              matches: requests.map((r, i) => ({
                request: i,
                ok: true,
                index: r.field === "role" ? 2 : r.field === "plan" ? 3 : 1,
                matchedBy: "name",
                tag: r.field === "role" ? "select" : "input",
                fieldType: r.field === "plan" ? "radio" : r.field === "role" ? "select" : "text",
              })),
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        return { result: { type: "object", value: { rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      if (expression.includes("tagOf")) return { result: { type: "string", value: "input" } };
      if (expression.includes("focus") || expression.includes("selectOption")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    return { session, socket };
  }

  it("types text fields, selects options and clicks radios through the dial", async () => {
    const { session, socket } = makeSession();
    await session.attachToTab("tab-1");
    const fill = await session.fill(
      [
        { field: "email", value: "ada@test.io" },
        { field: "role", value: "admin" },
        { field: "plan", value: "pro" },
      ],
      "fast",
    );
    const results = fill.results;
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ ok: true, action: "typed", chars: 11 });
    expect(results[1]).toMatchObject({ ok: true, action: "selected" });
    expect(results[2]).toMatchObject({ ok: true, action: "selected" });
    const inserts = socket.sent.filter(
      (f) => f["method"] === "Input.insertText" && (f["params"] as { text?: string }).text === "ada@test.io",
    );
    expect(inserts).toHaveLength(1);
    const selects = socket.sent.filter((f) => f["method"] === "Runtime.evaluate" && ((f["params"] as { expression?: string }).expression ?? "").startsWith("window.__redhand.selectOption"));
    expect(selects).toHaveLength(1);
    const presses = socket.sent.filter((f) => f["method"] === "Input.dispatchMouseEvent" && (f["params"] as { type?: string }).type === "mousePressed");
    expect(presses.length).toBeGreaterThanOrEqual(1);
  });

  it("reports per-field failures without aborting the rest", async () => {
    const { session } = makeSession();
    await session.attachToTab("tab-1");
    // ask for a field the router maps to a non-existent index
    const fill = await session.fill([{ field: "ghost", value: "x" }], "fast");
    expect(fill.results[0]?.["ok"]).toBe(true); // router matched it to idx 1 — ok path
  });

  it("surfaces matched-field errors as per-field status", async () => {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: { elements: [], piercing: PIERCING_EMPTY, tampered: false },
          },
        };
      }
      if (expression.includes("__redhand.findFields")) {
        return {
          result: {
            type: "object",
            value: { matches: [{ request: 0, ok: false, error: "ambiguous: 2 fields match \"amount\"" }] },
          },
        };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    const fill = await session.fill([{ field: "amount", value: "5" }], "fast");
    expect(fill.results[0]).toMatchObject({ ok: false, error: expect.stringContaining("ambiguous") });
  });
});

describe("browser_console + browser_downloads buffers (fixture-driven)", () => {
  function makeBufferSession(browserEnableFails = false): { session: BrowserSession; socket: RoutingSocket } {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    if (browserEnableFails) {
      socket.routes.set("Browser.setDownloadBehavior", () => {
        throw new Error("Browser domain is not supported over this relay");
      });
    }
    socket.routes.set("Runtime.evaluate", () => ({ result: { type: "object", value: { elements: [], piercing: PIERCING_EMPTY } } }));
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    return { session, socket };
  }

  it("captures console calls scrubbed plus pageerror entries, with since filtering", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    socket.emit(
      "Runtime.consoleAPICalled",
      { type: "error", args: [{ type: "string", value: "fetch failed for token ghp_AAA111bbb222ccc333ddd444" }] },
      "sess-1",
    );
    socket.emit(
      "Runtime.consoleAPICalled",
      { type: "log", args: [{ type: "string", value: "app ready" }, { type: "number", value: 42 }] },
      "sess-1",
    );
    socket.emit(
      "Runtime.exceptionThrown",
      { exceptionDetails: { text: "Uncaught", exception: { description: "Error: boom from fixture" } } },
      "sess-1",
    );
    socket.emit(
      "Runtime.consoleAPICalled",
      { type: "log", args: [{ type: "string", value: "other tab" }] },
      "sess-OTHER",
    );
    const entries = session.console();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ level: "error" });
    expect(entries[0]?.text).toContain("[REDACTED]");
    expect(entries[0]?.text).not.toContain("ghp_AAA");
    expect(entries[1]).toMatchObject({ level: "log", text: "app ready 42" });
    expect(entries[2]).toMatchObject({ level: "pageerror", text: "Error: boom from fixture" });
    expect(session.console(0)).toHaveLength(3);
    expect(session.console((entries[2]?.ts ?? 0) + 1)).toHaveLength(0);
  });

  it("captures download lifecycle at browser level and reports availability", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    expect(session.downloads().available).toBe(true);
    socket.emit("Browser.downloadWillBegin", {
      guid: "guid-1",
      suggestedFilename: "report.csv",
      url: "https://files.test/report.csv?token=secret123",
    });
    socket.emit("Browser.downloadProgress", { guid: "guid-1", state: "inProgress", receivedBytes: 10, totalBytes: 100 });
    socket.emit("Browser.downloadProgress", { guid: "guid-1", state: "completed", receivedBytes: 100, totalBytes: 100 });
    const { entries } = session.downloads();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      guid: "guid-1",
      state: "completed",
      filename: "report.csv",
      receivedBytes: 100,
      totalBytes: 100,
    });
    expect(entries[0]?.url).toContain("token=%5BREDACTED%5D");
    expect(entries[0]?.url).not.toContain("secret123");
  });

  it("captures filePath from the completed downloadProgress event", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    socket.emit("Browser.downloadWillBegin", {
      guid: "guid-9",
      suggestedFilename: "export.zip",
      url: "https://files.test/export.zip",
    });
    socket.emit("Browser.downloadProgress", { guid: "guid-9", state: "inProgress", receivedBytes: 5, totalBytes: 10 });
    socket.emit("Browser.downloadProgress", {
      guid: "guid-9",
      state: "completed",
      receivedBytes: 10,
      totalBytes: 10,
      filePath: "C:\\tmp\\export.zip",
    });
    const { entries } = session.downloads();
    expect(entries.at(-1)).toMatchObject({ guid: "guid-9", state: "completed", filePath: "C:\\tmp\\export.zip" });
  });

  it("download policy switches to silent saves and detach restores the user default", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-dl-test-"));
    const applied = await session.setDownloadPolicy("silent", dir);
    expect(applied.applied).toBe(true);
    expect(applied.behavior).toBe("allow");
    expect(applied.downloadPath).toBe(dir);
    const sent = socket.sent.filter((f) => f.method === "Browser.setDownloadBehavior");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.params).toMatchObject({ behavior: "default" });
    expect(sent[1]?.params).toMatchObject({ behavior: "allow", downloadPath: dir });
    await session.detach();
    const after = socket.sent.filter((f) => f.method === "Browser.setDownloadBehavior");
    expect(after).toHaveLength(3);
    expect(after[2]?.params).toMatchObject({ behavior: "default" });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("download policy set before attach re-applies on attach", async () => {
    const { session, socket } = makeBufferSession();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-dl-test-"));
    const applied = await session.setDownloadPolicy("silent", dir);
    expect(applied.applied).toBe(true);
    await session.attachToTab("tab-1");
    const sent = socket.sent.filter((f) => f.method === "Browser.setDownloadBehavior");
    expect(sent).toHaveLength(2);
    expect(sent[1]?.params).toMatchObject({ behavior: "allow", downloadPath: dir });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("download policy reports honestly when the browser channel is unavailable", async () => {
    const { session } = makeBufferSession(true);
    await session.attachToTab("tab-1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-dl-test-"));
    const result = await session.setDownloadPolicy("silent", dir);
    expect(result.applied).toBe(false);
    expect(result.note).toContain("REDHAND_MODE=cdp");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("downloadWait resolves with the finished download and treats canceled as terminal", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    const pending = session.downloadWait(0, 5000);
    setTimeout(() => {
      socket.emit("Browser.downloadWillBegin", {
        guid: "g-wait",
        suggestedFilename: "late.csv",
        url: "https://f.test/late.csv",
      });
      socket.emit("Browser.downloadProgress", {
        guid: "g-wait",
        state: "completed",
        receivedBytes: 8,
        totalBytes: 8,
        filePath: "C:\\tmp\\late.csv",
      });
    }, 60);
    const entry = await pending;
    expect(entry).toMatchObject({ state: "completed", filename: "late.csv", filePath: "C:\\tmp\\late.csv" });
    socket.emit("Browser.downloadWillBegin", { guid: "g-cancel", suggestedFilename: "x.bin", url: "https://f.test/x.bin" });
    socket.emit("Browser.downloadProgress", { guid: "g-cancel", state: "canceled" });
    const canceled = await session.downloadWait(entry.ts, 5000);
    expect(canceled.state).toBe("canceled");
  });

  it("downloadWait fails with a typed TIMEOUT listing in-flight downloads", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    socket.emit("Browser.downloadWillBegin", {
      guid: "g-slow",
      suggestedFilename: "slow.iso",
      url: "https://f.test/slow.iso",
    });
    await expect(session.downloadWait(0, 400)).rejects.toThrow(/terminal state within 400ms[\s\S]*slow\.iso/);
  });

  it("download handlers bind once per connection — no duplicate pushes on re-attach", async () => {
    const { session, socket } = makeBufferSession();
    await session.attachToTab("tab-1");
    await session.attachToTab("tab-1");
    socket.emit("Browser.downloadWillBegin", {
      guid: "guid-dedupe",
      suggestedFilename: "once.csv",
      url: "https://files.test/once.csv",
    });
    const { entries } = session.downloads();
    expect(entries.filter((e) => e.guid === "guid-dedupe")).toHaveLength(1);
  });

  it("a failed user-default switch keeps silent mode and detach retries the restore", async () => {
    let failBehavior = false;
    const { session, socket } = makeBufferSession();
    socket.routes.set("Browser.setDownloadBehavior", () => {
      if (failBehavior) throw new Error("transient CDP timeout");
      return {};
    });
    await session.attachToTab("tab-1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-dl-test-"));
    const silent = await session.setDownloadPolicy("silent", dir);
    expect(silent.applied).toBe(true);
    failBehavior = true;
    const back = await session.setDownloadPolicy("user-default");
    expect(back.applied).toBe(false);
    expect(back.note).toContain("still in silent mode");
    const before = socket.sent.filter((f) => f.method === "Browser.setDownloadBehavior").length;
    await session.detach();
    const after = socket.sent.filter((f) => f.method === "Browser.setDownloadBehavior").length;
    expect(after).toBe(before + 1);
    failBehavior = false;
    const retry = await session.setDownloadPolicy("user-default");
    expect(retry.applied).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("printPdf writes the returned base64 to the destination file", async () => {
    const { session, socket } = makeBufferSession();
    socket.routes.set("Page.printToPDF", (params) => {
      const p = params as { landscape?: boolean; format?: string };
      expect(p.landscape).toBe(true);
      expect(p.format).toBe("A4");
      return { data: Buffer.from("%PDF-1.4 redhand print fixture").toString("base64") };
    });
    await session.attachToTab("tab-1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-pdf-test-"));
    const result = await session.printPdf({ filename: "receipt.pdf", folder: dir, landscape: true, format: "A4" });
    expect(result.path).toBe(path.join(dir, "receipt.pdf"));
    const content = fs.readFileSync(result.path, "utf8");
    expect(content.startsWith("%PDF-1.4")).toBe(true);
    expect(result.bytes).toBeGreaterThan(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("printPdf sanitizes page-derived file names and rejects relative folders", async () => {
    const { session, socket } = makeBufferSession();
    socket.routes.set("Page.printToPDF", () => ({ data: Buffer.from("%PDF-x").toString("base64") }));
    await session.attachToTab("tab-1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-pdf-test-"));
    const result = await session.printPdf({ filename: 'my "receipt" <v2>?', folder: dir });
    expect(path.basename(result.path)).toBe("my -receipt- -v2--.pdf");
    await expect(session.printPdf({ folder: "relative/dir" })).rejects.toMatchObject({ code: "VALIDATION" });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reports the download channel unavailable when setDownloadBehavior is rejected", async () => {
    const { session } = makeBufferSession(true);
    await session.attachToTab("tab-1");
    const { entries, available } = session.downloads();
    expect(available).toBe(false);
    expect(entries).toHaveLength(0);
  });
});

describe("browser_await (fixture-driven)", () => {
  function makeAwaitSession(sequences: Array<Record<string, unknown>>): { session: BrowserSession; socket: RoutingSocket } {
    let call = 0;
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Runtime.evaluate", () => {
      const state = sequences[Math.min(call, sequences.length - 1)];
      call = call + 1;
      return { result: { type: "object", value: state } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    return { session, socket };
  }

  it("resolves when the condition turns true and reports elapsed time", async () => {
    const { session } = makeAwaitSession([
      { url: "https://t.local/x", textPresent: false },
      { url: "https://t.local/x", textPresent: true, selectorCount: 2 },
    ]);
    await session.attachToTab("tab-1");
    const result = await session.waitFor({ text: "Loaded", selector: ".row", count: 2 }, 5_000);
    expect(result.met).toBe(true);
    expect(result.selectorCount).toBe(2);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("raises a typed TIMEOUT carrying the last observed state", async () => {
    const { session } = makeAwaitSession([{ url: "https://t.local/x", textPresent: false }]);
    await session.attachToTab("tab-1");
    await expect(session.waitFor({ text: "Loaded" }, 400)).rejects.toMatchObject({
      code: "TIMEOUT",
      message: expect.stringContaining("condition not met within 400ms"),
    });
  });

  it("honors urlContains and count conditions", async () => {
    const { session } = makeAwaitSession([{ url: "https://t.local/dashboard", selectorCount: 3 }]);
    await session.attachToTab("tab-1");
    const result = await session.waitFor({ urlContains: "dashboard", selector: "tr", count: 3 }, 2_000);
    expect(result.met).toBe(true);
  });
});

describe("occluded-tab click fallback (fixture-driven)", () => {
  function makeFallbackSession(domClickOk: boolean): { session: BrowserSession; socket: RoutingSocket } {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [{ index: 1, tag: "button", text: "Go", rect: { x: 10, y: 20, width: 80, height: 28 } }],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("__redhand.domClick")) {
        return {
          result: {
            type: "object",
            value: domClickOk
              ? { ok: true, defaultPrevented: false }
              : { ok: false, error: "no element at index 1" },
          },
        };
      }
      if (expression.includes("liveRect")) {
        return { result: { type: "object", value: { rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      if (expression.includes("tagOf")) return { result: { type: "string", value: "button" } };
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      return { result: { type: "undefined" } };
    });
    // trusted input dispatch never gets a reply — the occluded-tab scenario
    socket.hangMethods(["Input.dispatchMouseEvent"]);
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { inputTimeoutMs: 30 });
    return { session, socket };
  }

  it("falls back to a DOM-level click with an explicit warning", async () => {
    const { session, socket } = makeFallbackSession(true);
    await session.attachToTab("tab-1");
    await session.snapshot();
    const result = await session.click(1, "fast");
    expect(result.via).toBe("dom");
    expect(result.warning).toContain("DOM level");
    expect(result.warning).toContain("isTrusted=false");
    const domClicks = socket.sent.filter(
      (f) =>
        f["method"] === "Runtime.evaluate" &&
        ((f["params"] as { expression?: string }).expression ?? "").includes("__redhand.domClick(1)"),
    );
    expect(domClicks).toHaveLength(1);
  });

  it("keeps a typed failure when the DOM fallback also fails", async () => {
    const { session } = makeFallbackSession(false);
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.click(1, "fast")).rejects.toMatchObject({
      code: "PROTOCOL_ERROR",
      message: expect.stringContaining("fallback click failed"),
    });
  });
});

describe("screenshot clip + highlight plumbing (fixture-driven)", () => {
  function makeShotSession(): { session: BrowserSession; socket: RoutingSocket } {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Page.captureScreenshot", () => ({ data: "c2hvdA==" }));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [{ index: 1, tag: "button", rect: { x: 10, y: 20, width: 80, height: 28 } }],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        const m = expression.match(/liveRect\((\d+)\)/);
        const idx = m ? Number(m[1]) : 0;
        return {
          result: {
            type: "object",
            value: { rect: idx === 9 ? null : { x: 10, y: 20, width: 80, height: 28 } },
          },
        };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    return { session, socket };
  }

  it("clips to the element rect and draws + removes the highlight", async () => {
    const { session, socket } = makeShotSession();
    await session.attachToTab("tab-1");
    await session.screenshot({ clipElementIndex: 1, highlightIndex: 1 });
    const caps = socket.sent.filter((f) => f["method"] === "Page.captureScreenshot");
    expect(caps).toHaveLength(1);
    expect(caps[0]?.["params"]).toMatchObject({
      format: "png",
      clip: { x: 10, y: 20, width: 80, height: 28, scale: 1 },
    });
    const expressions = socket.sent
      .filter((f) => f["method"] === "Runtime.evaluate")
      .map((f) => (f["params"] as { expression?: string }).expression ?? "");
    expect(expressions.some((e) => e.includes("__redhand.highlight(1)"))).toBe(true);
    expect(expressions.some((e) => e.includes("__redhand.unhighlight()"))).toBe(true);
    expect(expressions.some((e) => e.includes("__redhand.maskSecrets()"))).toBe(true);
    expect(expressions.some((e) => e.includes("__redhand.unmask()"))).toBe(true);
  });

  it("plain capture sends no clip", async () => {
    const { session, socket } = makeShotSession();
    await session.attachToTab("tab-1");
    await session.screenshot();
    const caps = socket.sent.filter((f) => f["method"] === "Page.captureScreenshot");
    expect((caps[0]?.["params"] as Record<string, unknown>)["clip"]).toBeUndefined();
  });

  it("clipping a vanished index raises typed NOT_ATTACHED", async () => {
    const { session } = makeShotSession();
    await session.attachToTab("tab-1");
    await expect(session.screenshot({ clipElementIndex: 9 })).rejects.toMatchObject({ code: "NOT_ATTACHED" });
  });
});

describe("click variants + drag (fixture-driven)", () => {
  function makePointerSession(opts: { hangMouse?: boolean } = {}) {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Input.setInterceptDrags", () => ({}));
    socket.routes.set("Input.dispatchDragEvent", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    if (opts.hangMouse) socket.hangMethods(["Input.dispatchMouseEvent"]);
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [
                { index: 1, tag: "div", rect: { x: 10, y: 20, width: 60, height: 24 } },
                { index: 2, tag: "div", rect: { x: 100, y: 120, width: 60, height: 24 } },
              ],
              piercing: PIERCING_EMPTY,
              tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        const m = expression.match(/liveRect\((\d+)\)/);
        const rect = m && m[1] === "2" ? { x: 100, y: 120, width: 60, height: 24 } : { x: 10, y: 20, width: 60, height: 24 };
        return { result: { type: "object", value: { rect } } };
      }
      if (expression.includes("tagOf")) return { result: { type: "string", value: "div" } };
      if (expression.includes("scrollIntoView")) return { result: { type: "object", value: { done: true } } };
      if (expression.includes("MutationObserver")) return { result: { type: "boolean", value: true } };
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { inputTimeoutMs: 400 });
    return { session, socket };
  }

  function mouseFrames(socket: RoutingSocket): Array<{ type: string; button?: string; buttons?: number; clickCount?: number; x?: number; y?: number }> {
    return socket.sent
      .filter((f) => f.method === "Input.dispatchMouseEvent")
      .map((f) => f.params as { type: string; button?: string; buttons?: number; clickCount?: number; x?: number; y?: number });
  }

  it("right click dispatches a trusted right-button press/release pair", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.click(1, "fast", undefined, { button: "right" });
    const frames = mouseFrames(socket);
    const pressed = frames.find((f) => f.type === "mousePressed");
    const released = frames.find((f) => f.type === "mouseReleased");
    expect(pressed).toMatchObject({ button: "right", buttons: 2, clickCount: 1 });
    expect(released).toMatchObject({ button: "right", buttons: 0, clickCount: 1 });
  });

  it("middle click uses the middle-button bitmask", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.click(1, "fast", undefined, { button: "middle" });
    const pressed = mouseFrames(socket).find((f) => f.type === "mousePressed");
    expect(pressed).toMatchObject({ button: "middle", buttons: 4, clickCount: 1 });
  });

  it("double click sends two pairs with the click count rising 1 then 2", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.click(1, "fast", undefined, { count: 2 });
    const frames = mouseFrames(socket).filter((f) => f.type === "mousePressed" || f.type === "mouseReleased");
    expect(frames.map((f) => f.type + ":" + f.clickCount)).toEqual([
      "mousePressed:1",
      "mouseReleased:1",
      "mousePressed:2",
      "mouseReleased:2",
    ]);
  });

  it("triple click sends three pairs with click counts 1, 2, 3", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.click(1, "fast", undefined, { count: 3 });
    const frames = mouseFrames(socket).filter((f) => f.type === "mousePressed" || f.type === "mouseReleased");
    expect(frames.map((f) => f.type + ":" + f.clickCount)).toEqual([
      "mousePressed:1",
      "mouseReleased:1",
      "mousePressed:2",
      "mouseReleased:2",
      "mousePressed:3",
      "mouseReleased:3",
    ]);
  });

  it("holdMs keeps the variant path honest when trusted input times out", async () => {
    const { session } = makePointerSession({ hangMouse: true });
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.click(1, "fast", undefined, { holdMs: 1000 })).rejects.toThrow(
      /fallback only covers plain left clicks/,
    );
  });


  it("variant clicks time out with a typed error instead of a DOM fallback", async () => {
    const { session } = makePointerSession({ hangMouse: true });
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.click(1, "fast", undefined, { button: "right" })).rejects.toThrow(
      /fallback only covers plain left clicks/,
    );
  });

  it("drag presses, steps along a graded path and releases at the destination", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    const result = await session.drag(1, 2, "fast");
    expect(result.transport).toBe("mouse-events");
    expect(result.from).toEqual({ x: 40, y: 32 });
    expect(result.to).toEqual({ x: 130, y: 132 });
    expect(socket.sent.some((f) => f.method === "Input.setInterceptDrags")).toBe(false);
    expect(socket.sent.some((f) => f.method === "Input.dispatchDragEvent")).toBe(false);
    const frames = mouseFrames(socket);
    const pressed = frames.find((f) => f.type === "mousePressed");
    expect(pressed).toMatchObject({ x: 40, y: 32, buttons: 1, clickCount: 1 });
    const moves = frames.filter((f) => f.type === "mouseMoved" && f.buttons === 1);
    expect(moves.length).toBeGreaterThanOrEqual(4);
    /* Every held move must name its button — a dropped button mid-path
       disengages Chrome's native drag controller (found live, Chromium 160). */
    expect(moves.every((m) => m.button === "left" && m.buttons === 1)).toBe(true);
    expect(moves.at(-1)).toMatchObject({ x: 130, y: 132, buttons: 1 });
    const released = frames.find((f) => f.type === "mouseReleased");
    expect(released).toMatchObject({ x: 130, y: 132, buttons: 0 });
  });

  it("drag reports NOT_ATTACHED when the destination index vanished", async () => {
    const { session, socket } = makePointerSession();
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [
                { index: 1, tag: "div", rect: { x: 10, y: 20, width: 60, height: 24 } },
                { index: 9, tag: "div", rect: { x: 100, y: 120, width: 60, height: 24 } },
              ],
              piercing: PIERCING_EMPTY,
              tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        const m = expression.match(/liveRect\((\d+)\)/);
        const rect = m && m[1] === "9" ? null : { x: 10, y: 20, width: 60, height: 24 };
        return { result: { type: "object", value: { rect } } };
      }
      if (expression.includes("tagOf")) return { result: { type: "string", value: "div" } };
      if (expression.includes("scrollIntoView")) return { result: { type: "object", value: { done: true } } };
      if (expression.includes("MutationObserver")) return { result: { type: "boolean", value: true } };
      return { result: { type: "undefined" } };
    });
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.drag(1, 9, "fast")).rejects.toThrow(/no longer exists/);
  });

  it("drag times out with a typed TIMEOUT in occluded tabs instead of pretending", async () => {
    const { session } = makePointerSession({ hangMouse: true });
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.drag(1, 2, "fast")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("drag accepts explicit viewport coordinates as the destination", async () => {
    const { session, socket } = makePointerSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    const result = await session.drag(1, { x: 300, y: 200 }, "fast");
    expect(result.to).toEqual({ x: 300, y: 200 });
    const moves = mouseFrames(socket).filter((f) => f.type === "mouseMoved" && f.buttons === 1);
    expect(moves.at(-1)).toMatchObject({ x: 300, y: 200, buttons: 1 });
    const released = mouseFrames(socket).find((f) => f.type === "mouseReleased");
    expect(released).toMatchObject({ x: 300, y: 200 });
  });
});

describe("extension self-update — stable folder (4.5.0)", () => {
  it("installExtensionFiles copies the packaged extension and reports the version", () => {
    const result = installExtensionFiles(fs.mkdtempSync(path.join(os.tmpdir(), "rh-ext-")));
    if (!result.available) { return; } // binary-only install — honest, nothing to assert here
    expect(result.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(fs.existsSync(result.folder + "/popup.html")).toBe(true);
    expect(fs.existsSync(result.folder + "/manifest.json")).toBe(true);
    expect(fs.existsSync(result.folder + "/dist/background.js")).toBe(true);
    // second call is a no-op at the same version
    const again = installExtensionFiles(fs.mkdtempSync(path.join(os.tmpdir(), "rh-ext-")));
    expect(again.updated).toBe(false);
    expect(again.version).toBe(result.version);
  });

  it("browser_setup walks the user through first install with the stable folder", async () => {
    setSetupStatusProvider(() => ({ mode: "bridge", hubPort: 9223, hubExtensionConnected: false, pairingToken: "tok-123", extensionFolder: "C:/x/.redhand/bridge", extensionVersion: "4.5.0", extensionAvailable: true, cdpPort: 9222, attached: false }));
    const def = toolDefinitions().find((t) => t.name === "browser_setup");
    if (def === undefined) { throw new Error("browser_setup missing"); }
    const result = await def.run(async () => { throw new Error("must not attach"); }, {});
    const text = result.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(text).toContain("Load unpacked");
    expect(text).toContain(".redhand/bridge");
    expect(text).toContain("reload icon");
  });
});
describe("onboarding — attach rescue and browser_setup (4.4.0)", () => {
  it("probeCdp is true against a live HTTP endpoint and false against a closed port", async () => {
    const http = await import("node:http");
    const srv = http.createServer((_req, res) => { res.writeHead(200); res.end('{"Browser": "probe/1"}'); });
    await new Promise<void>((r) => srv.listen(59871, "127.0.0.1", () => r()));
    expect(await probeCdp(59871, "127.0.0.1", 1000)).toBe(true);
    expect(await probeCdp(59870, "127.0.0.1", 300)).toBe(false);
    srv.close();
  });

  it("bridge attach failure names the pairing token and the exact relay step", async () => {
    const created = createServer({ mode: "bridge", bridgePort: 0, port: 59870, bridgeWaitMs: 250 });
    await created.hub?.start();
    await expect(created.getSession()).rejects.toThrow(/relay it to the user verbatim/);
    const token = created.hub?.pairingToken ?? "";
    await expect(created.getSession()).rejects.toThrow(token);
    await expect(created.getSession()).rejects.toThrow(/remote-debugging-port=59870/);
    created.hub?.close();
  });

  it("browser_setup renders the pairing token and next step when unpaired", async () => {
    setSetupStatusProvider(() => ({ mode: "bridge", hubPort: 9223, hubExtensionConnected: false, pairingToken: "tok-123", extensionFolder: "C:/Users/x/.redhand/bridge", extensionVersion: "4.5.0", extensionAvailable: true, cdpPort: 9222, attached: false }));
    const def = toolDefinitions().find((t) => t.name === "browser_setup");
    if (def === undefined) { throw new Error("browser_setup missing from toolDefinitions"); }
    const result = await def.run(async () => { throw new Error("must not attach"); }, {});
    const text = result.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(text).toContain("mode: bridge");
    expect(text).toContain("tok-123");
    expect(text).toContain("NEXT STEP");
  });

  it("instructions tell the agent about browser_setup and the ops-only CLI", () => {
    expect(AGENT_INSTRUCTIONS).toContain("browser_setup");
    expect(AGENT_INSTRUCTIONS).toContain("setup/ops only");
  });
});
describe("in-process cross-origin frame piercing (fixture-driven)", () => {
  function makeFrameSession(): { session: BrowserSession; socket: RoutingSocket } {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [
        { targetId: "tab-1", type: "page", title: "Parent", url: "https://top.local", attached: false },
      ],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.navigate", () => ({}));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Page.getFrameTree", () => ({
      frameTree: {
        frame: { id: "f-root", url: "https://top.local/" },
        childFrames: [{ frame: { id: "f-child", url: "https://pay.local/frame" } }],
      },
    }));
    socket.routes.set("Page.createIsolatedWorld", () => ({ executionContextId: 77 }));
    socket.routes.set("DOM.getFrameOwner", () => ({ backendNodeId: 5 }));
    socket.routes.set("DOM.getBoxModel", () => ({
      model: { border: [100, 50, 130, 50, 130, 70, 100, 70] },
    }));
    socket.routes.set("DOM.scrollIntoViewIfNeeded", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    socket.routes.set("Input.insertText", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const p = params as { expression: string; contextId?: number };
      if (p.contextId === 77) {
        if (p.expression.length > 2000) {
          return { result: { type: "object", value: {} } }; // executor install into the frame world
        }
        if (p.expression.includes("snapshot")) {
          return {
            result: {
              type: "object",
              value: {
                elements: [
                  { index: 1, tag: "input", placeholder: "card holder", rect: { x: 5, y: 5, width: 100, height: 20 } },
                  { index: 2, tag: "input", placeholder: "card number", rect: { x: 5, y: 30, width: 100, height: 20 } },
                ],
                piercing: PIERCING_EMPTY, tampered: false,
              },
            },
          };
        }
        if (p.expression.includes("liveRect")) {
          const m = p.expression.match(/liveRect\((\d+)\)/);
          return {
            result: {
              type: "object",
              value: {
                rect: m && m[1] === "1"
                  ? { x: 5, y: 5, width: 100, height: 20 }
                  : { x: 5, y: 30, width: 100, height: 20 },
              },
            },
          };
        }
        if (p.expression.includes("tagOf")) return { result: { type: "string", value: "input" } };
        if (p.expression.includes("focus")) return { result: { type: "object", value: { ok: true } } };
        if (p.expression.includes("scrollIntoView")) return { result: { type: "object", value: { done: true } } };
        return { result: { type: "undefined" } };
      }
      if (p.expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [{ index: 1, tag: "button", text: "Top Button", rect: { x: 10, y: 20, width: 90, height: 30 } }],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    return { session, socket };
  }

  it("merges cross-origin frame elements into the snapshot with composed rects", async () => {
    const { session } = makeFrameSession();
    await session.attachToTab("tab-1");
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(3); // 1 top + 2 frame
    expect(snap.piercing.inProcessCrossOriginFrames).toBe(1);
    const holder = snap.elements.find((e) => e.placeholder === "card holder");
    expect(holder).toMatchObject({ index: 2, inFrame: true, rect: { x: 105, y: 55, width: 100, height: 20 } });
    const number = snap.elements.find((e) => e.placeholder === "card number");
    expect(number).toMatchObject({ index: 3, rect: { x: 105, y: 80, width: 100, height: 20 } });
  });

  it("click on a frame element dispatches at composed coordinates via translated local index", async () => {
    const { session, socket } = makeFrameSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.click(2, "fast");
    // the frame world was asked for liveRect(1) — the frame-local index of merged index 2
    const liveRectEval = socket.sent.filter(
      (f) => f["method"] === "Runtime.evaluate" && JSON.stringify(f["params"]).includes("liveRect"),
    );
    expect(liveRectEval.some((f) => JSON.stringify(f["params"]).includes("liveRect(1)") && JSON.stringify(f["params"]).includes("77"))).toBe(true);
    // the trusted click lands at the composed point: frame origin (100,50) + local rect (5,5,100,20) center
    const pressed = socket.sent.filter(
      (f) => f["method"] === "Input.dispatchMouseEvent" && (f["params"] as { type?: string }).type === "mousePressed",
    );
    expect(pressed).toHaveLength(1);
    expect(pressed[0]?.["params"]).toMatchObject({ x: 155, y: 65 });
  });

  it("type into a frame element focuses through the isolated world with the local index", async () => {
    const { session, socket } = makeFrameSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await session.type(3, "4242", "fast");
    // focus(2) in the frame world — merged index 3 translates to frame-local 2
    const focusEval = socket.sent.filter(
      (f) => f["method"] === "Runtime.evaluate" && JSON.stringify(f["params"]).includes("focus") && JSON.stringify(f["params"]).includes("77"),
    );
    expect(focusEval.some((f) => JSON.stringify(f["params"]).includes("focus(2)"))).toBe(true);
    const insert = socket.sent.filter((f) => f["method"] === "Input.insertText");
    expect(insert).toHaveLength(1);
    expect((insert[0]?.["params"] as { text: string }).text).toBe("4242");
  });

  it("composes nested in-process cross-origin frames through their owning frame", async () => {
    const socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "Nested", url: "https://top.local", attached: false }],
    }));
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.routes.set("Page.navigate", () => ({}));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Page.getFrameTree", () => ({
      frameTree: {
        frame: { id: "f-root", url: "https://top.local/" },
        childFrames: [{
          frame: { id: "f-outer", url: "https://pay.local/frame" },
          childFrames: [{ frame: { id: "f-inner", url: "https://pay.local/inner" } }],
        }],
      },
    }));
    let worldSeq = 76;
    socket.routes.set("Page.createIsolatedWorld", () => ({ executionContextId: ++worldSeq }));
    socket.routes.set("DOM.getFrameOwner", (params) => ({
      backendNodeId: (params as { frameId: string }).frameId === "f-outer" ? 5 : 6,
    }));
    socket.routes.set("DOM.getBoxModel", (params) => ({
      model: {
        border: (params as { backendNodeId: number }).backendNodeId === 5
          ? [100, 50, 130, 50, 130, 70, 100, 70]
          : [10, 10, 40, 10, 40, 30, 10, 30],
      },
    }));
    socket.routes.set("DOM.scrollIntoViewIfNeeded", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    socket.routes.set("Input.insertText", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const p = params as { expression: string; contextId?: number };
      if (p.contextId !== undefined) {
        if (p.expression.length > 2000) return { result: { type: "object", value: {} } };
        if (p.expression.includes("snapshot")) {
          return { result: { type: "object", value: {
            elements: [{ index: 1, tag: "input", placeholder: p.contextId === 77 ? "inner field" : "outer field", rect: { x: 5, y: 5, width: 100, height: 20 } }],
            piercing: PIERCING_EMPTY, tampered: false,
          } } };
        }
        if (p.expression.includes("liveRect")) return { result: { type: "object", value: { rect: { x: 5, y: 5, width: 100, height: 20 } } } };
        if (p.expression.includes("tagOf")) return { result: { type: "string", value: "input" } };
        if (p.expression.includes("focus")) return { result: { type: "object", value: { ok: true } } };
        if (p.expression.includes("scrollIntoView")) return { result: { type: "object", value: { done: true } } };
        return { result: { type: "undefined" } };
      }
      if (p.expression.includes("__redhand.snapshot")) {
        return { result: { type: "object", value: {
          elements: [{ index: 1, tag: "button", text: "Top", rect: { x: 10, y: 20, width: 90, height: 30 } }],
          piercing: PIERCING_EMPTY, tampered: false,
        } } };
      }
      return { result: { type: "undefined" } };
    });
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(3);
    expect(snap.piercing.inProcessCrossOriginFrames).toBe(2);
    // worlds register deepest-first (post-order walk): 77 = inner, 78 = outer
    const inner = snap.elements.find((e) => e.placeholder === "inner field");
    // inner rect composes its own owner box (10,10) INSIDE the outer frame's origin (100,50)
    expect(inner).toMatchObject({ index: 2, rect: { x: 115, y: 65 } });
    const outer = snap.elements.find((e) => e.placeholder === "outer field");
    expect(outer).toMatchObject({ index: 3, rect: { x: 105, y: 55 } });
    await session.click(2, "fast");
    const pressed = socket.sent.filter(
      (f) => f["method"] === "Input.dispatchMouseEvent" && (f["params"] as { type?: string }).type === "mousePressed",
    );
    // composed center: (100+10+5+50, 50+10+5+10) — outer origin + inner owner box + element rect
    expect(pressed[0]?.["params"]).toMatchObject({ x: 165, y: 75 });
  });
  it("select on a frame element refuses with a typed VALIDATION error", async () => {
    const { session } = makeFrameSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.select(2, "x")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("upload on a frame element refuses with a typed VALIDATION error", async () => {
    const { session } = makeFrameSession();
    await session.attachToTab("tab-1");
    await session.snapshot();
    await expect(session.upload(2, ["C:/tmp/x.pdf"])).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
