import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { computeHubHmac } from "./bridge-hub.js";

/**
 * Serve-process regression for GitHub issue #1: run the BUILT server exactly
 * the way `redhand serve` / `npx redhand-mcp` do, then prove the OS really
 * holds the loopback listener the log advertises. v0.2.0 printed
 * "bridge hub listening on ws://127.0.0.1:9223/" without ever binding — the
 * extension got connection refused and netstat showed nothing.
 *
 * Also pins the lifecycle contract around it: a tokenless/wrong-token dial is
 * refused, closing stdin shuts the hub down cleanly, and a second instance on
 * the same port fails loudly instead of logging a phantom hub.
 */

const ENTRY = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const TOKEN = "e2e0pairing0token0123456789abcdef0123";

const children: ChildProcess[] = [];

/** Spawn the built server with a pinned pairing token; stderr is read live. */
function spawnServe(port: string, cdpPort?: string): { child: ChildProcess; read: () => string } {
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, REDHAND_BRIDGE_PORT: port, REDHAND_BRIDGE_TOKEN: TOKEN, ...(cdpPort !== undefined ? { REDHAND_CDP_PORT: cdpPort } : {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  let text = "";
  void child.stderr?.on("data", (chunk: unknown) => {
    text += String(chunk);
  });
  return { child, read: () => text };
}

afterAll(() => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null && !child.killed) {
      child.kill();
    }
  }
});

async function waitForStderr(source: () => string, pattern: RegExp, timeoutMs = 15_000): Promise<RegExpMatchArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = source().match(pattern);
    if (match !== null) return match;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`child stderr never matched ${String(pattern)}; got:\n${source().slice(-500)}`);
}

function exitWithin(child: ChildProcess, timeoutMs = 15_000): Promise<number | null> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve(child.exitCode);
      return;
    }
    const timer = setTimeout(() => reject(new Error("child did not exit in time")), timeoutMs);
    child.once("close", (code: number | null) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.once("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("serve process lifecycle", () => {
  it("really listens on the hub URL it logs — issue #1 regression", async () => {
    const serve = spawnServe("0");
    const match = await waitForStderr(
      serve.read,
      /listening on (ws:\/\/127\.0\.0\.1:\d+\/\?role=extension)/,
    );
    const url = match[1] ?? "";
    // The token is printed on its own line, never inside a URL.
    expect(url).not.toContain("token=");
    expect(serve.read()).toMatch(new RegExp(`pairing token: ${TOKEN}`));
    // The exact dial the bridge extension performs once the token is pasted:
    // connect → answer the HMAC challenge → the hub keeps the socket.
    const dial = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      dial.once("open", () => resolve());
      dial.once("unexpected-response", () => reject(new Error("hub refused the extension dial")));
      dial.once("error", reject);
    });
    const authed = new Promise<void>((resolve, reject) => {
      dial.on("message", (data) => {
        const msg = JSON.parse(String(data)) as { op?: string; nonce?: string };
        if (msg.op === "challenge" && typeof msg.nonce === "string") {
          dial.send(JSON.stringify({ op: "hello", role: "extension", hmac: computeHubHmac(msg.nonce, TOKEN) }));
        }
        if (msg.op === "auth-ok") {
          resolve();
        }
        if (msg.op === undefined) {
          reject(new Error("hub closed mid-handshake"));
        }
      });
      dial.once("close", (code: number) => reject(new Error(`hub closed with ${code}`)));
    });
    await authed;
    dial.close();

    // Lifecycle: stdin EOF is a clean, explicit shutdown (exit 0, logged).
    serve.child.stdin?.end();
    expect(await exitWithin(serve.child)).toBe(0);
    expect(serve.read()).toContain("stdio closed");
  }, 30_000);

  it("closes a peer that cannot prove the pairing token", async () => {
    const serve = spawnServe("0");
    const match = await waitForStderr(serve.read, /listening on (ws:\/\/127\.0\.0\.1:\d+\/\?role=extension)/);
    const bad = new WebSocket(`${match[1]}`);
    // The hub challenges; a garbage HMAC gets the socket closed with 4401.
    await new Promise<void>((resolve) => {
      bad.once("open", () => resolve());
      bad.once("error", () => resolve());
    });
    bad.on("message", (data) => {
      const msg = JSON.parse(String(data)) as { op?: string; nonce?: string };
      if (msg.op === "challenge") {
        bad.send(JSON.stringify({ op: "hello", role: "extension", hmac: "deadbeef" }));
      }
    });
    const closed = new Promise<number>((resolve) => {
      bad.once("close", (code: number) => resolve(code));
    });
    expect(await closed).toBe(4401);
    bad.terminate();
    serve.child.kill();
  }, 30_000);

  it("a second instance on the same port fails loudly, the first keeps serving", async () => {
    const first = spawnServe("0");
    const match = await waitForStderr(first.read, /listening on ws:\/\/127\.0\.0\.1:(\d+)\/\?role=extension/);
    const port = match[1] ?? "";
    /* the second instance probes CDP before giving up — aim it at a closed port so the fail-loudly path is what runs */
    const second = spawnServe(port, "59870");
    expect(await exitWithin(second.child)).not.toBe(0);
    const secondStderr = second.read();
    expect(secondStderr).toContain("BIND_FAILED");
    expect(secondStderr).toContain("held by another redhand instance");
    expect(secondStderr).toContain("no CDP browser answered");
    // The first instance survives the collision — its hub is still there.
    const dial = new WebSocket(`ws://127.0.0.1:${port}/?role=extension`);
    await new Promise<void>((resolve, reject) => {
      dial.once("open", () => resolve());
      dial.once("unexpected-response", () => reject(new Error("the first hub died in the collision")));
      dial.once("error", reject);
    });
    dial.close();
    first.child.stdin?.end();
    expect(await exitWithin(first.child)).toBe(0);
    expect(first.read()).toContain("stdio closed");
  }, 30_000);
});
