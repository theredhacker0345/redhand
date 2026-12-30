import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CdpClient, RedhandError } from "@redhand/core";
import type { SocketLike } from "@redhand/core";
import { BrowserSession } from "./session.js";
import { setSetupStatusProvider, toolDefinitions } from "./tools.js";

const UPLOAD_FILE = path.join(os.tmpdir(), `redhand-tools-test-${process.pid}.txt`);
const DLDIR = fs.mkdtempSync(path.join(os.tmpdir(), "rh-dl-tools-"));

const PIERCING_EMPTY = { shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 };

/** Fixture-driven socket covering every CDP method the tools touch. */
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
    this.handler?.(JSON.stringify(reply));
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

describe("tool handlers (fixture-driven session)", () => {
  setSetupStatusProvider(() => ({ mode: "bridge", hubPort: 9223, hubExtensionConnected: false, pairingToken: "probe-token", extensionFolder: "C:/Users/x/.redhand/bridge", extensionVersion: "4.5.0", extensionAvailable: true, cdpPort: 9222, attached: false }));
  let socket: RoutingSocket;
  let session: BrowserSession;

  beforeAll(async () => {
    socket = new RoutingSocket();
    socket.routes.set("Target.getTargets", () => ({
      targetInfos: [{ targetId: "tab-1", type: "page", title: "T", url: "https://t.local", attached: false }],
    }));
    let attachCount = 0;
    socket.routes.set("Target.attachToTarget", () => ({ sessionId: `sess-${++attachCount}` }));
    socket.routes.set("Target.createTarget", () => ({ targetId: "tab-2" }));
    socket.routes.set("Target.detachFromTarget", () => ({}));
    socket.routes.set("Page.navigate", () => ({}));
    socket.routes.set("Page.addScriptToEvaluateOnNewDocument", () => ({}));
    socket.routes.set("Page.captureScreenshot", () => ({ data: "c2hvdA==" }));
    socket.routes.set("Page.printToPDF", () => ({ data: "JVBERi0xLjQgdG9vbHMgZml4dHVyZQ==" }));
    socket.routes.set("Input.insertText", () => ({}));
    socket.routes.set("Input.dispatchMouseEvent", () => ({}));
    socket.routes.set("Input.dispatchKeyEvent", () => ({}));
    socket.routes.set("DOM.getDocument", () => ({ root: { nodeId: 1 } }));
    socket.routes.set("DOM.querySelector", () => ({ nodeId: 5 }));
    socket.routes.set("DOM.setFileInputFiles", () => ({}));
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("markUpload")) {
        return { result: { type: "object", value: { ok: true, isFile: true } } };
      }
      if (expression.includes("fireChange")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("resolveElement")) {
        return {
          result: {
            type: "object",
            value: { matches: [{ index: 1, tag: "button", text: "Go", score: 100 }] },
          },
        };
      }
      if (expression.includes("tagOf")) {
        const m = expression.match(/tagOf\((\d+)\)/);
        return { result: { type: "string", value: m && m[1] === "2" ? "select" : "button" } };
      }
      if (expression.includes("__redhand.snapshot")) {
        return {
          result: {
            type: "object",
            value: {
              elements: [
                { index: 1, tag: "button", text: "Go", rect: { x: 10, y: 20, width: 80, height: 28 } },
                { index: 2, tag: "select", rect: { x: 10, y: 60, width: 140, height: 26 } },
              ],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        return { result: { type: "object", value: { rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      if (expression.includes("focus") || expression.includes("selectOption")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { type: "boolean", value: true } };
      }
      if (expression.includes("__redhand.extract")) {
        return {
          result: {
            type: "object",
            value: { selector: ".row", matched: 1, truncated: false, tables: [], records: [{ tag: "div", text: "row" }] },
          },
        };
      }
      if (expression.includes("__redhand.findFields")) {
        return {
          result: {
            type: "object",
            value: { matches: [{ request: 0, ok: true, index: 2, matchedBy: "name", tag: "input", fieldType: "email" }] },
          },
        };
      }
      if (expression.includes("__redhand.checkAwait")) {
        return {
          result: { type: "object", value: { url: "https://t.local/", textPresent: true } },
        };
      }
      if (expression.includes("JSON.stringify")) {
        return { result: { type: "string", value: '{"ok":true}' } };
      }
      return { result: { type: "string", value: "evaluated" } };
    });
    session = BrowserSession.fromClient(CdpClient.fromSocket(socket), { loadEventTimeoutMs: 50 });
    await session.attachToTab("tab-1");
    await session.snapshot();
    fs.writeFileSync(UPLOAD_FILE, "upload fixture\n");
  });

  it("runs every tool handler without throwing and yields content", { timeout: 20_000 }, async () => {
    const inputs: Record<string, Record<string, unknown>> = {
      browser_click: { index: 1, humanize: "fast" },
      browser_type: { index: 1, text: "quick", humanize: "fast" },
      browser_press: { key: "enter" },
      browser_scroll: { direction: "down", amount: 2 },
      browser_select: { index: 2, value: "b" },
      browser_hover: { index: 1, humanize: "fast" },
      browser_evaluate: { expression: "JSON.stringify({ok:true})" },
      browser_screenshot: {},
      browser_extract: { selector: ".row" },
      browser_fill: { fields: [{ field: "email", value: "x@example.com" }] },
      browser_await: { text: "ready" },
      browser_console: {},
      browser_downloads: {},
      browser_wait_settled: {},
      browser_network: {},
      browser_tabs: {},
      browser_snapshot: {},
      browser_navigate: { url: "https://t.local/next" },
      browser_create_tab: { url: "https://t.local/new" },
      browser_switch_tab: { targetId: "tab-1" },
      browser_upload: { index: 2, paths: [UPLOAD_FILE] },
      browser_act: { action: "click", target: "Go" },
      browser_downloads_policy: { mode: "silent", folder: DLDIR },
      browser_download_wait: { since: 0, timeoutMs: 300 },
      browser_drag: { from: 1, to: 2 },
      browser_print_pdf: { filename: "t.pdf", folder: DLDIR },
    };
    for (const tool of toolDefinitions()) {
      const input = inputs[tool.name];
      try {
        const content = await tool.run(async () => session, input ?? {});
        expect(content.length).toBeGreaterThan(0);
      } catch (err) {
        // browser_download_wait with nothing finished times out — typed, expected
        if (tool.name === "browser_download_wait" && err instanceof RedhandError && err.code === "TIMEOUT") continue;
        throw err;
      }
    }
  });

  it("click with a vanished index reports a typed NOT_ATTACHED error", async () => {
    socket.routes.set("Runtime.evaluate", (params) => {
      const expression = (params as { expression: string }).expression;
      if (expression.includes("tagOf")) {
        const m = expression.match(/tagOf\((\d+)\)/);
        return { result: { type: "string", value: m && m[1] === "2" ? "input" : "button" } };
      }
      if (expression.includes("__redhand.snapshot")) {
        return { result: { type: "object", value: { elements: [], piercing: PIERCING_EMPTY } } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      return { result: { type: "object", value: { rect: null } } };
    });
    const clickTool = toolDefinitions().find((t) => t.name === "browser_click");
    expect(clickTool).toBeDefined();
    await expect(clickTool?.run(async () => session, { index: 9 })).rejects.toMatchObject({ code: "NOT_ATTACHED" });
  });

  it("ghost mode types with cadence (multiple trusted insert calls)", async () => {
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
              elements: [{ index: 1, tag: "input", rect: { x: 10, y: 20, width: 80, height: 28 } }],
              piercing: PIERCING_EMPTY, tampered: false,
            },
          },
        };
      }
      if (expression.includes("liveRect")) {
        return { result: { type: "object", value: { rect: { x: 10, y: 20, width: 80, height: 28 } } } };
      }
      if (expression.includes("focus")) {
        return { result: { type: "object", value: { ok: true } } };
      }
      if (expression.includes("scrollIntoView")) {
        return { result: { type: "object", value: { done: true } } };
      }
      return { result: { type: "undefined" } };
    });
    const before = socket.sent.filter((f) => f["method"] === "Input.insertText").length;
    const typeTool = toolDefinitions().find((t) => t.name === "browser_type");
    await typeTool?.run(async () => session, { index: 1, text: "abc", humanize: "ghost" });
    const after = socket.sent.filter((f) => f["method"] === "Input.insertText").length;
    expect(after - before).toBeGreaterThanOrEqual(3);
  });
});
