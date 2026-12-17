import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CdpClient } from "@redhand/core";
import type { SocketLike } from "@redhand/core";
import { BrowserSession } from "./session.js";

/**
 * OOPiF frame piercing, frame-aware routing, and frame uploads — all
 * fixture-driven: routes are keyed by method AND sessionId so the frame
 * session and the top document can answer differently.
 */

const PIERCING_EMPTY = { shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 };

class SessionSocket implements SocketLike {
  readonly sent: Array<{ method: string; sessionId?: string; params: object }> = [];
  private handler: ((data: string) => void) | null = null;
  private routes = new Map<string, (params: object, sessionId?: string) => unknown>();

  send(data: string): void {
    const frame = JSON.parse(data) as { id: number; method: string; params: object; sessionId?: string };
    this.sent.push({ method: frame.method, sessionId: frame.sessionId, params: frame.params });
    const route = this.routes.get(frame.method);
    const reply = { id: frame.id, result: route !== undefined ? route(frame.params, frame.sessionId) : {} };
    this.handler?.(JSON.stringify(reply));
  }

  set(method: string, route: (params: object, sessionId?: string) => unknown): void {
    this.routes.set(method, route);
  }

  emit(method: string, params: object, sessionId?: string): void {
    this.handler?.(JSON.stringify({ method, params, sessionId }));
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

const TOP_SNAPSHOT = {
  elements: [{ index: 1, tag: "button", text: "Top", rect: { x: 10, y: 20, width: 80, height: 28 } }],
  piercing: PIERCING_EMPTY,
  tampered: false,
};
const FRAME_SNAPSHOT = {
  elements: [{ index: 1, tag: "input", text: "card", rect: { x: 5, y: 5, width: 100, height: 20 } }],
  piercing: PIERCING_EMPTY,
  tampered: false,
};

describe("OOPiF frame piercing (fixture-driven)", () => {
  let socket: SessionSocket;
  let session: BrowserSession;

  async function flush(): Promise<void> {
    await new Promise((r) => setTimeout(r, 10));
  }

  beforeAll(async () => {
    socket = new SessionSocket();
    socket.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local" }],
    }));
    socket.set("Target.attachToTarget", (_p, sessionId) => {
      void sessionId;
      return { sessionId: sessionId === undefined ? "sess-1" : "frame-1" };
    });
    socket.set("Target.setAutoAttach", () => ({}));
    socket.set("Page.enable", () => ({}));
    socket.set("Runtime.enable", () => ({}));
    socket.set("Network.enable", () => ({}));
    socket.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.set("Page.getFrameTree", (_p, sessionId) => ({
      frameTree: { frame: { id: sessionId === "frame-1" ? "frame-9" : "top-frame" } },
    }));
    socket.set("DOM.getFrameOwner", () => ({ backendNodeId: 77 }));
    socket.set("DOM.getBoxModel", () => ({
      model: { border: [100, 50, 300, 50, 300, 250, 100, 250] },
    }));
    socket.set("DOM.getDocument", () => ({ root: { nodeId: 1 } }));
    socket.set("DOM.querySelector", () => ({ nodeId: 5 }));
    socket.set("DOM.setFileInputFiles", () => ({}));
    socket.set("Runtime.evaluate", (params, sessionId) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("__redhand.snapshot")) {
        return sessionId === "frame-1"
          ? { result: { type: "object", value: FRAME_SNAPSHOT } }
          : { result: { type: "object", value: TOP_SNAPSHOT } };
      }
      if (expression.includes("markUpload")) {
        return { result: { type: "object", value: { ok: true, isFile: true } } };
      }
      if (expression.includes("fireChange")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("tagOf")) {
        return { result: { type: "string", value: "input" } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      if (expression.includes("liveRect")) {
        return sessionId === "frame-1"
          ? { result: { type: "object", value: { rect: { x: 5, y: 5, width: 100, height: 20 } } } }
          : { result: { type: "object", value: { rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      return { result: { type: "object", value: { rect: null } } };
    });
    socket.set("Input.dispatchMouseEvent", () => ({}));
    session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { allowOopif: true });
    await session.attachToTab("tab-1");
    socket.emit("Target.attachedToTarget", {
      sessionId: "frame-1",
      targetInfo: { targetId: "f-1", type: "iframe", url: "https://cross.local/form" },
    });
    await flush();
  });

  it("merges the frame snapshot with a composed viewport rect", async () => {
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(2);
    const frameElement = snap.elements[1];
    expect(frameElement?.index).toBe(2);
    expect(frameElement?.rect.x).toBe(105);
    expect(frameElement?.rect.y).toBe(55);
    expect(frameElement?.inFrame).toBe(true);
    expect(snap.piercing.crossOriginFramesPierced).toBe(1);
  });

  it("routes uploads for frame elements through the frame session", async () => {
    const file = path.join(os.tmpdir(), `redhand-oopif-${process.pid}.txt`);
    fs.writeFileSync(file, "fixture\n");
    const result = await session.upload(2, [file]);
    expect(result.via).toBe("frame session");
    const setFiles = socket.sent.filter((f) => f.method === "DOM.setFileInputFiles");
    expect(setFiles).toHaveLength(1);
    expect(setFiles[0]?.sessionId).toBe("frame-1");
    expect((setFiles[0]?.params as { files: string[] }).files).toEqual([file]);
  });

  it("clicks frame elements with top-level trusted input at composed coordinates", async () => {
    const result = await session.click(2, "fast");
    expect(result.via).toBe("input");
    expect(result.point?.x).toBe(155);
    expect(result.point?.y).toBe(65);
    const pressed = socket.sent.filter(
      (f) => f.method === "Input.dispatchMouseEvent" && (f.params as { type?: string }).type === "mousePressed",
    );
    expect(pressed.length).toBeGreaterThan(0);
    expect(pressed.at(-1)?.sessionId).toBe("sess-1");
  });

  it("reports detached frames and stops routing to them", async () => {
    socket.emit("Target.detachedFromTarget", { sessionId: "frame-1" });
    await flush();
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(1);
    expect(snap.piercing.crossOriginFramesPierced).toBeUndefined();
  });

  it("skips frames whose owner box cannot be resolved", async () => {
    socket.set("DOM.getFrameOwner", () => {
      throw new Error("no owner");
    });
    socket.emit("Target.attachedToTarget", {
      sessionId: "frame-2",
      targetInfo: { targetId: "f-2", type: "iframe", url: "https://cross.local/other" },
    });
    await flush();
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(1);
  });
});

describe("bridge mode stays out of OOPiF", () => {
  it("ignores iframe auto-attach events when piercing is disabled", async () => {
    const socket = new SessionSocket();
    socket.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local" }],
    }));
    socket.set("Target.attachToTarget", () => ({ sessionId: "sess-1" }));
    socket.set("Page.enable", () => ({}));
    socket.set("Runtime.enable", () => ({}));
    socket.set("Network.enable", () => ({}));
    socket.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.set("Runtime.evaluate", () => ({
      result: {
        type: "object",
        value: { elements: TOP_SNAPSHOT.elements, piercing: PIERCING_EMPTY, tampered: false },
      },
    }));
    const session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { allowOopif: false });
    await session.attachToTab("tab-1");
    socket.emit("Target.attachedToTarget", {
      sessionId: "frame-x",
      targetInfo: { targetId: "f-x", type: "iframe", url: "https://cross.local" },
    });
    await new Promise((r) => setTimeout(r, 10));
    const snap = await session.snapshot();
    expect(snap.elements).toHaveLength(1);
    const frameInstalls = socket.sent.filter((f) => f.sessionId === "frame-x");
    expect(frameInstalls).toHaveLength(0);
  });
});
