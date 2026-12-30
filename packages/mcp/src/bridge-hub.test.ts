import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { WebSocket } from "ws";
import { CdpClient } from "@redhand/core";
import { BridgeHub, computeHubHmac } from "./bridge-hub.js";
import { hubHandshakePrelude } from "./session.js";

/**
 * Relay tests: a real BridgeHub on an ephemeral loopback port, a fake
 * extension peer, and a real CdpClient as the agent. No browser needed —
 * the fake extension scripts the chrome.debugger side with fixture data,
 * proving the full translation chain end-to-end.
 */

let hub: BridgeHub;
let port = 0;
const FIXTURE_TABS = [
  { targetId: "101", title: "Huntr — bug bounties", url: "https://huntr.com/challenges", active: true },
  { targetId: "202", title: "GitHub", url: "https://github.com", active: false },
];
/** Fake extension peer: relays hub ops like the real MV3 worker would,
   *  answering the hub's HMAC challenge with the given token. */
class FakeExtension {
  socket: WebSocket;
  private openPromise: Promise<void>;
  private handler: ((msg: Record<string, unknown>) => void) | null = null;

  constructor(url: string, private readonly token: string) {
    this.socket = new WebSocket(url);
    this.openPromise = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", reject);
    });
    this.socket.on("message", (data) => {
      const msg = JSON.parse(String(data)) as Record<string, unknown>;
      if (msg["op"] === "challenge" && typeof msg["nonce"] === "string") {
        this.socket.send(JSON.stringify({ op: "hello", role: "extension", hmac: computeHubHmac(msg["nonce"], this.token) }));
        return;
      }
      this.handler?.(msg);
    });
  }

  send(msg: object): void {
    this.socket.send(JSON.stringify(msg));
  }

  /** Route hub ops to fixture behavior. */
  setHandler(handler: (msg: Record<string, unknown>) => void): void {
    this.handler = handler;
  }

  async waitOpen(): Promise<void> {
    await this.openPromise;
  }

  close(): void {
    this.socket.close();
  }
}

let ext: FakeExtension;

beforeAll(async () => {
  hub = new BridgeHub({ port: 0, token: "test-token" });
  await hub.start();
  const url = hub.extensionUrl;
  port = Number(url.match(/:(\d+)/)?.[1] ?? 0);
  expect(port).toBeGreaterThan(0);
  ext = new FakeExtension(`${hub.extensionUrl}&fixture=1`, "test-token");
  await ext.waitOpen();
});

beforeEach(() => {
  // Default routing used by the tests that exercise tabs/cdp flows.
  ext.setHandler((msg) => {
    if (msg["op"] === "tabsReq") {
      ext.send({
        op: "tabsRes",
        reqId: msg["reqId"],
        tabs: FIXTURE_TABS.map((t) => ({ ...t })),
      });
    }
    if (msg["op"] === "ext-cdp") {
      ext.send({ op: "ext-cdp-res", reqId: msg["reqId"], result: { called: msg["method"] } });
    }
  });
});

afterEach(() => {
  ext.setHandler(() => {});
});

afterAll(() => {
  ext.close();
  hub.close();
});

describe("BridgeHub version handshake (4.5.0)", () => {
  it("auth-ok carries the server version so the extension can self-report staleness", async () => {
    const hub = new BridgeHub({ port: 0, token: "ver-token", authTimeoutMs: 10_000 });
    await hub.start();
    try {
      const port = Number(hub.extensionUrl.match(/:(\d+)/)?.[1] ?? 0);
      const seen: Array<Record<string, unknown>> = [];
      const probe = new WebSocket(`ws://127.0.0.1:${port}/?role=extension`);
      const done = new Promise<void>((resolve, reject) => {
        probe.on("message", (d) => {
          const msg = JSON.parse(String(d)) as Record<string, unknown>;
          seen.push(msg);
          if (msg.op === "challenge" && typeof msg.nonce === "string") {
            probe.send(JSON.stringify({ op: "hello", role: "extension", hmac: computeHubHmac(msg.nonce, "ver-token") }));
          }
          if (msg.op === "auth-ok") { resolve(); }
        });
        setTimeout(() => reject(new Error("no auth-ok with serverVersion")), 5_000);
      });
      await done;
      const ok = seen.find((m) => m.op === "auth-ok");
      expect(typeof ok?.serverVersion).toBe("string");
      expect(String(ok?.serverVersion)).toMatch(/^\d+\.\d+\.\d+$/);
      probe.close();
    } finally {
      hub.close();
    }
  });
});
describe("BridgeHub relay", () => {

  it("handles a late hello — a re-sent challenge does not fail a correct token", async () => {
    const lateHub = new BridgeHub({ port: 0, token: "late-token", authTimeoutMs: 10_000 });
    await lateHub.start();
    try {
      const latePort = Number(lateHub.extensionUrl.match(/:(\d+)/)?.[1] ?? 0);
      const agentPromise = CdpClient.connect(`ws://127.0.0.1:${latePort}/?role=agent`, {
        prelude: hubHandshakePrelude("late-token"),
      });
      // answer the challenge 1.5s late — the hub retransmits at 1s, so the
      // retransmit lands AFTER the hello; the prelude must skip it
      const challenge = new Promise<string>((resolve) => {
        const probe = new WebSocket(`ws://127.0.0.1:${latePort}/?role=agent`);
        probe.on("message", (d) => {
          const msg = JSON.parse(String(d));
          if (msg.op === "challenge") {
            setTimeout(() => {
              probe.send(JSON.stringify({ op: "hello", role: "agent", hmac: computeHubHmac(msg.nonce, "late-token") }));
              resolve("answered");
            }, 1_500);
          }
        });
        setTimeout(() => probe.close(), 4_000);
      });
      expect(await challenge).toBe("answered");
      await agentPromise;
      expect(lateHub.agentConnected).toBe(true);
    } finally {
      lateHub.close();
    }
  }, 15_000);
  it("closes a peer that cannot prove the pairing token (wrong HMAC)", async () => {
    const authHub = new BridgeHub({ port: 0, token: "auth-token", authTimeoutMs: 2_000 });
    await authHub.start();
    const authPort = Number(authHub.extensionUrl.match(/:(\d+)/)?.[1] ?? 0);
    const bad = new WebSocket(`ws://127.0.0.1:${authPort}/?role=extension`);
    await new Promise<void>((resolve) => {
      bad.once("open", () => resolve());
      bad.once("error", () => resolve());
    });
    // Answer the challenge with a garbage HMAC — the hub closes with 4401.
    const challenged = new Promise<void>((resolve) => {
      bad.once("message", (data) => {
        const msg = JSON.parse(String(data)) as { op?: string; nonce?: string };
        if (msg.op === "challenge") {
          bad.send(JSON.stringify({ op: "hello", role: "extension", hmac: "deadbeef" }));
          resolve();
        }
      });
    });
    await challenged;
    const closed = new Promise<number>((resolve) => {
      bad.once("close", (code: number) => resolve(code));
    });
    expect(await closed).toBe(4401);
    bad.terminate();
    authHub.close();
  }, 15_000);

  it("closes a peer that never answers the handshake (auth deadline)", async () => {
    const authHub = new BridgeHub({ port: 0, token: "auth-token", authTimeoutMs: 2_000 });
    await authHub.start();
    const authPort = Number(authHub.extensionUrl.match(/:(\d+)/)?.[1] ?? 0);
    const silent = new WebSocket(`ws://127.0.0.1:${authPort}/?role=extension`);
    await new Promise<void>((resolve) => {
      silent.once("open", () => resolve());
      silent.once("error", () => resolve());
    });
    const closed = new Promise<number>((resolve) => {
      silent.once("close", (code: number) => resolve(code));
    });
    expect(await closed).toBe(4401);
    authHub.close();
  }, 15_000);

  it("relays Target.getTargets → tabsRes as typed targetInfos", async () => {
    const agent = await CdpClient.connect(`ws://127.0.0.1:${port}/?role=agent`, { prelude: hubHandshakePrelude("test-token") });
    const targets = await agent.getTargets();
    expect(targets.length).toBe(2);
    expect(targets[0]?.targetId).toBe("101");
    expect(targets[0]?.title).toBe("Huntr — bug bounties");
    agent.close();
  });

  it("relays session-scoped commands to the extension and back", async () => {
    const agent = await CdpClient.connect(`ws://127.0.0.1:${port}/?role=agent`, { prelude: hubHandshakePrelude("test-token") });
    const resultSchema = z.object({ called: z.string() });
    const result = await agent.send("Page.enable", {}, { sessionId: "101", schema: resultSchema });
    expect(result.called).toBe("Page.enable");
    agent.close();
  });

  it("routes chrome.debugger events to the agent socket with mapped sessionId", async () => {
    const seen: Array<object> = [];
    const off = hub.onEvent((frame) => seen.push(frame));
    // Simulate the extension feeding a browser event through the socket.
    ext.send({ op: "event", tabId: 101, method: "Page.frameStartedLoading", params: { frameId: "f1" } });
    await new Promise((r) => setTimeout(r, 200));
    off();
    expect(seen.length).toBeGreaterThan(0);
  });

  it("relays Target.attachToTarget → ext-attached as a sessionId reply", async () => {
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    ext.setHandler((msg) => {
      if (msg["op"] === "ext-attach") ext.send({ op: "ext-attached", reqId: msg["reqId"], tabId: msg["tabId"] });
    });
    const attachSchema = z.object({ sessionId: z.string() });
    const result = await agent.send("Target.attachToTarget", { targetId: "101" }, { schema: attachSchema });
    expect(result.sessionId).toBe("101");
    agent.close();
  });

  it("relays Target.attachToTarget errors from the extension to the agent", async () => {
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    ext.setHandler((msg) => {
      if (msg["op"] === "ext-attach") {
        ext.send({ op: "ext-attach-error", reqId: msg["reqId"], tabId: msg["tabId"], message: "Cannot attach to this target" });
      }
    });
    await expect(
      agent.send("Target.attachToTarget", { targetId: "999" }),
    ).rejects.toThrow("Cannot attach to this target");
    agent.close();
  });

  it("relays Target.detachFromTarget and resolves the agent reply", async () => {
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    ext.setHandler((msg) => {
      if (msg["op"] === "ext-detach") ext.send({ op: "ext-detached", reqId: msg["reqId"], tabId: msg["tabId"] });
    });
    await expect(
      agent.send("Target.detachFromTarget", { sessionId: "101" }),
    ).resolves.toBeDefined();
    agent.close();
  });

  it("surfaces extension CDP errors as agent JSON-RPC errors", async () => {
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    ext.setHandler((msg) => {
      if (msg["op"] === "ext-cdp") {
        ext.send({ op: "ext-cdp-err", reqId: msg["reqId"], message: "No node with the given id" });
      }
    });
    await expect(agent.send("DOM.resolveNode", { nodeId: 42 }, { sessionId: "101" })).rejects.toThrow(
      "No node with the given id",
    );
    agent.close();
  });

  it("rejects browser-level methods that cannot cross the bridge", async () => {
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    await expect(agent.send("Browser.getVersion")).rejects.toThrow("not supported over the bridge");
    agent.close();
  });

  it("ignores garbage frames from either side without crashing", async () => {
    ext.send("this is not json" as unknown as object);
    ext.send({ unknownOp: true });
    await new Promise((r) => setTimeout(r, 100));
    // hub is still alive: a follow-up tabs query still works
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    const targets = await agent.getTargets();
    expect(targets.length).toBe(2);
    agent.close();
  });

  it("replaces a reconnected extension peer", async () => {
    expect(hub.extensionConnected).toBe(true);
    const second = new FakeExtension(`${hub.extensionUrl}&fixture=2`, "test-token");
    await second.waitOpen();
    // the first socket should have been closed with 4000 "replaced"
    await new Promise((r) => setTimeout(r, 200));
    expect(ext.socket.readyState).not.toBe(WebSocket.OPEN);
    // the new peer answers queries
    second.setHandler((msg) => {
      if (msg["op"] === "tabsReq") {
        second.send({ op: "tabsRes", reqId: msg["reqId"], tabs: FIXTURE_TABS.map((t) => ({ ...t })) });
      }
    });
    const agent = await CdpClient.connect(`${hub.agentUrl}`, { prelude: hubHandshakePrelude("test-token") });
    const targets = await agent.getTargets();
    expect(targets.length).toBe(2);
    agent.close();
    ext = second;
  });
});

/**
 * Bind lifecycle — regression for GitHub issue #1: v0.2.0 served a "listening"
 * log without ever binding, so the extension's dial was refused and netstat
 * showed nothing on 9223. These tests pin what start() must guarantee:
 * a real loopback listener behind the advertised URL, a typed loud failure on
 * a bind error, and start() being single-shot.
 */
describe("BridgeHub bind lifecycle", () => {
  it("binds the advertised loopback URL for real — a tokened extension dial succeeds", async () => {
    const bindHub = new BridgeHub({ port: 0, token: "bind-token" });
    try {
      await bindHub.start();
      expect(bindHub.agentUrl).toBe(`ws://127.0.0.1:${bindHub.bridgePort}/?role=agent`);
      const dial = new WebSocket(bindHub.extensionUrl);
      await new Promise<void>((resolve, reject) => {
        dial.once("open", () => resolve());
        dial.once("unexpected-response", () => reject(new Error("hub refused the extension dial")));
        dial.once("error", reject);
      });
      expect(dial.readyState).toBe(WebSocket.OPEN);
      dial.close();
    } finally {
      bindHub.close();
    }
  });

  it("fails loudly with BIND_FAILED when the port is already taken", async () => {
    const first = new BridgeHub({ port: 0, token: "first" });
    try {
      await first.start();
      const second = new BridgeHub({ port: first.bridgePort, token: "second" });
      try {
        await expect(second.start()).rejects.toMatchObject({
          code: "BIND_FAILED",
          message: expect.stringContaining("already in use"),
        });
      } finally {
        second.close();
      }
    } finally {
      first.close();
    }
  });

  it("refuses a second start() on the same hub with BIND_FAILED", async () => {
    const onceHub = new BridgeHub({ port: 0, token: "once" });
    try {
      await onceHub.start();
      await expect(onceHub.start()).rejects.toMatchObject({ code: "BIND_FAILED" });
    } finally {
      onceHub.close();
    }
  });
});
