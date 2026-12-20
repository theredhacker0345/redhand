import { beforeAll, describe, expect, it } from "vitest";
import { CdpClient } from "@redhand/core";
import type { SocketLike } from "@redhand/core";
import { BrowserSession } from "./session.js";

/**
 * Multi-tab operation: background attach policy (no activation in headed
 * browsers, activation in headless), per-call tab routing, and background
 * tab creation — all fixture-driven, no real browser.
 */

const PIERCING_EMPTY = { shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 };

const SNAPSHOT_ELEMENTS = {
  elements: [{ index: 1, tag: "button", text: "Go", rect: { x: 10, y: 20, width: 80, height: 28 } }],
  piercing: PIERCING_EMPTY,
  tampered: false,
};

/** Session-aware fixture socket: routes see (params, sessionId). */
class TabSocket implements SocketLike {
  readonly sent: Array<{ method: string; sessionId?: string; params: Record<string, unknown> }> = [];
  private handler: ((data: string) => void) | null = null;
  private routes = new Map<string, (params: object, sessionId?: string) => unknown>();
  private lastReply = new Map<string, unknown>();

  /** Result payload of the most recent call to a method (attach replies). */
  lastResultOf(method: string): Record<string, unknown> | undefined {
    return this.lastReply.get(method) as Record<string, unknown> | undefined;
  }

  constructor(attachSessions: string[]) {
    let next = 0;
    this.routes.set("Target.getTargets", () => ({
      targetInfos: [
        { targetId: "tab-1", type: "page", title: "One", url: "https://one.local", active: true },
        { targetId: "tab-2", type: "page", title: "Two", url: "https://two.local" },
      ],
    }));
    this.routes.set("Target.attachToTarget", () => ({ sessionId: attachSessions[next++] ?? "sess-x" }));
    this.routes.set("Target.createTarget", (params) => ({
      targetId: `tab-new-${(params as { background?: boolean }).background === true ? "bg" : "fg"}`,
    }));
    this.routes.set("Target.activateTarget", () => ({}));
    this.routes.set("Page.enable", () => ({}));
    this.routes.set("Network.enable", () => ({}));
    this.routes.set("Runtime.enable", () => ({}));
    this.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    this.routes.set("Page.navigate", () => ({}));
    this.routes.set("Input.dispatchMouseEvent", () => ({}));
    this.routes.set("Input.dispatchKeyEvent", () => ({}));
    this.routes.set("Input.insertText", () => ({}));
    this.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return { result: { type: "object", value: SNAPSHOT_ELEMENTS } };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      if (expression.includes("scrollIntoView") || expression.includes("liveRect")) {
        return { result: { type: "object", value: { done: true, rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      return { result: { type: "undefined" } };
    });
  }

  set(method: string, route: (params: object, sessionId?: string) => unknown): void {
    this.routes.set(method, route);
  }

  send(data: string): void {
    const frame = JSON.parse(data) as { id: number; method: string; sessionId?: string; params: object };
    this.sent.push({ method: frame.method, sessionId: frame.sessionId, params: frame.params as Record<string, unknown> });
    const route = this.routes.get(frame.method);
    const result = route !== undefined ? route(frame.params, frame.sessionId) : {};
    this.lastReply.set(frame.method, result);
    this.handler?.(JSON.stringify({ id: frame.id, result }));
  }

  close(): void {
    this.handler?.("");
  }

  onMessage(handler: (data: string) => void): void {
    this.handler = handler;
  }

  onClose(_handler: () => void): void {}

  onError(_handler: (err: Error) => void): void {}
}

const HEADLESS_UA = "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/159.0.0.0 Safari/537.36";
const HEADED_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36";

describe("multi-tab operation (fixture-driven)", () => {
  let socket: TabSocket;
  let session: BrowserSession;
  /** Session id of tab-2's operated op, captured by the routing test. */
  let tabTwoSession: string;

  beforeAll(async () => {
    socket = new TabSocket(["sess-1", "sess-2", "sess-3", "sess-4"]);
    socket.set("Browser.getVersion", () => ({ userAgent: HEADED_UA }));
    session = BrowserSession.fromClient(CdpClient.fromSocket(socket));
    await session.attachToTab("tab-1");
  });

  it("headless browsers activate on attach (background input cannot work there)", async () => {
    const s = new TabSocket(["sess-h"]);
    s.set("Browser.getVersion", () => ({ userAgent: HEADLESS_UA }));
    const h = BrowserSession.fromClient(CdpClient.fromSocket(s));
    await h.attachToTab("tab-1");
    const activations = s.sent.filter((f) => f.method === "Target.activateTarget");
    expect(activations).toHaveLength(1);
    expect(activations[0]?.params).toMatchObject({ targetId: "tab-1" });
  });

  it("headed browsers attach without stealing focus", async () => {
    expect(socket.sent.filter((f) => f.method === "Target.activateTarget")).toHaveLength(0);
  });

  it("bringToFront is the explicit opt-in to raise a tab", async () => {
    const s = new TabSocket(["sess-bf"]);
    s.set("Browser.getVersion", () => ({ userAgent: HEADED_UA }));
    const b = BrowserSession.fromClient(CdpClient.fromSocket(s));
    await b.attachToTab("tab-1", { bringToFront: true });
    expect(s.sent.filter((f) => f.method === "Target.activateTarget")).toHaveLength(1);
  });

  it("a per-call tab attaches in the background and leaves the default op alone", async () => {
    await session.snapshot("tab-2");
    const attach = socket.sent.filter((f) => f.method === "Target.attachToTarget").at(-1);
    expect(attach?.params).toMatchObject({ targetId: "tab-2" });
    tabTwoSession = String(socket.lastResultOf("Target.attachToTarget")?.sessionId);
    const snapEvals = socket.sent.filter((f) => f.method === "Runtime.evaluate" && f.sessionId === tabTwoSession);
    expect(snapEvals.length).toBeGreaterThan(0);
    expect(socket.sent.filter((f) => f.method === "Target.activateTarget")).toHaveLength(0);
    /* The next default-scope call still evaluates on the original session. */
    await session.snapshot();
    const defaultEvals = socket.sent.filter((f) => f.method === "Runtime.evaluate" && f.sessionId === "sess-1");
    expect(defaultEvals.length).toBeGreaterThan(2);
  });

  it("snapshot indices stay per-tab", async () => {
    await session.click(1, "fast", "tab-2");
    const moved = socket.sent.filter((f) => f.method === "Input.dispatchMouseEvent");
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.at(-1)?.sessionId).toBe(tabTwoSession);
  });

  it("an unknown target id is a typed VALIDATION error", async () => {
    await expect(session.snapshot("nope")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("createTab opens the new tab in the background in headed browsers", async () => {
    const created = await session.createTab("https://new.local");
    const create = socket.sent.filter((f) => f.method === "Target.createTarget").at(-1);
    expect(create?.params).toMatchObject({ url: "https://new.local", background: true });
    expect(created.targetId).toBe("tab-new-bg");
    expect(socket.sent.filter((f) => f.method === "Target.activateTarget")).toHaveLength(0);
  });

  it("re-attaching a tab replaces its session cleanly", async () => {
    await session.attachToTab("tab-1");
    const detach = socket.sent.filter((f) => f.method === "Target.detachFromTarget" && f.params["sessionId"] === "sess-1");
    expect(detach).toHaveLength(1);
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(1);
  });

  it("headless createTab does not pass background", async () => {
    const s = new TabSocket(["sess-hc"]);
    s.set("Browser.getVersion", () => ({ userAgent: HEADLESS_UA }));
    const h = BrowserSession.fromClient(CdpClient.fromSocket(s));
    await h.createTab("https://new.local");
    const create = s.sent.filter((f) => f.method === "Target.createTarget").at(-1);
    expect(create?.params).toMatchObject({ url: "https://new.local", background: false });
  });
});
