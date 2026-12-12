import { describe, expect, it } from "vitest";
import { CdpClient } from "./cdp-client.js";
import {
  checkAwait,
  domClick,
  extract,
  findFields,
  highlight,
  renderPiercing,
  unhighlight,
} from "./index-layer.js";
import type { SocketLike } from "./socket.js";

/** Fixture-driven socket for the v0.3.0 orchestration functions. */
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

const PIERCING = { shadowRoots: 2, closedShadowRoots: 1, sameOriginFrames: 1, crossOriginFramesSkipped: 1 };

function makeClient(route: (expression: string) => unknown): { client: CdpClient; socket: RoutingSocket } {
  const socket = new RoutingSocket();
  socket.routes.set("Runtime.evaluate", (params) => {
    const expression = (params as { expression: string }).expression;
    return { result: { type: "object", value: route(expression) } };
  });
  return { client: CdpClient.fromSocket(socket), socket };
}

describe("index-layer v0.3.0 orchestration over fixture CDP socket", () => {
  it("findFields parses the executor matches envelope", async () => {
    const { client } = makeClient(() => ({
      matches: [{ request: 0, ok: true, index: 3, matchedBy: "label", tag: "input", fieldType: "email" }],
    }));
    const result = await findFields(client, "sess-1", [{ field: "Email", value: "x" }]);
    expect(result.matches[0]).toMatchObject({ ok: true, index: 3, matchedBy: "label" });
  });

  it("findFields throws VALIDATION on malformed executor output", async () => {
    const { client } = makeClient(() => ({ matches: "nope" }));
    await expect(findFields(client, "sess-1", [{ field: "x", value: "y" }])).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("extract returns the typed result and maps executor error envelopes to VALIDATION", async () => {
    const ok = makeClient(() => ({
      selector: "table", matched: 1, truncated: false,
      tables: [{ headers: ["A"], rows: [{ A: "1" }] }],
      records: [],
    }));
    const result = await extract(ok.client, "sess-1", { selector: "table" });
    expect(result.matched).toBe(1);
    expect(result.tables[0]?.rows[0]).toEqual({ A: "1" });

    const bad = makeClient(() => ({ error: "invalid selector: div[" }));
    await expect(extract(bad.client, "sess-1", { selector: "div[" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: "invalid selector: div[",
    });
  });

  it("checkAwait parses per-condition state", async () => {
    const { client } = makeClient(() => ({
      url: "https://t.local/x", textPresent: true, textGone: false, selectorCount: 2,
    }));
    const result = await checkAwait(client, "sess-1", { text: "go", selector: "tr" });
    expect(result.textPresent).toBe(true);
    expect(result.selectorCount).toBe(2);
  });

  it("domClick and highlight validate their envelopes", async () => {
    const ok = makeClient((expression) =>
      expression.includes("domClick") ? { ok: true, defaultPrevented: true } : { done: true, rect: { x: 1, y: 2, width: 3, height: 4 } },
    );
    const click = await domClick(ok.client, "sess-1", 2);
    expect(click.ok).toBe(true);
    const hi = await highlight(ok.client, "sess-1", 2);
    expect(hi.done).toBe(true);
    expect(hi.rect).toEqual({ x: 1, y: 2, width: 3, height: 4 });

    const bad = makeClient((expression) =>
      expression.includes("domClick") ? { ok: "yes" } : { done: 1 },
    );
    await expect(domClick(bad.client, "sess-1", 2)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(highlight(bad.client, "sess-1", 2)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("unhighlight evaluates and resolves", async () => {
    const { client, socket } = makeClient(() => ({ done: true }));
    await unhighlight(client, "sess-1");
    const expressions = socket.sent.map((f) => (f["params"] as { expression?: string }).expression ?? "");
    expect(expressions.some((e) => e.includes("__redhand.unhighlight()"))).toBe(true);
  });

  it("renderPiercing reports what was pierced and skipped", () => {
    expect(renderPiercing(PIERCING)).toContain("2 shadow root(s) pierced (1 closed)");
    expect(renderPiercing(PIERCING)).toContain("1 same-origin iframe(s) descended");
    expect(renderPiercing(PIERCING)).toContain("1 cross-origin iframe(s) skipped");
    expect(renderPiercing({ shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 })).toBe(
      "no shadow roots or iframes on page",
    );
  });
});
