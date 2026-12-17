import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * OperatorBench driver.
 *
 * The harness never talks to page internals directly — everything goes
 * through the MCP tool surface of whatever server is under test, via a
 * small ToolDriver interface. The default adapter speaks the redhand tool
 * vocabulary (browser_snapshot, browser_click, …); other server authors
 * supply an adapter mapping THEIR tools onto the same interface. Tasks are
 * written against the interface only, so the scorecard compares
 * capabilities, not vocabulary.
 *
 * Turn counting is the honest cost metric: every tool round-trip counts,
 * including re-snapshots and retries.
 */

export class ToolCallError extends Error {
  constructor(message, { code, raw } = {}) {
    super(message);
    this.name = "ToolCallError";
    this.code = code ?? "TOOL_ERROR";
    this.raw = raw;
  }
}

export class McpDriver {
  /**
   * @param command argv array for the server under test, e.g.
   *   ["node", "packages/mcp/dist/bin.js"]
   * @param adapter tool-name mapping (defaults to the redhand vocabulary)
   */
  constructor(command, { label = "server", callTimeoutMs = 60_000 } = {}) {
    this.command = command;
    this.label = label;
    this.callTimeoutMs = callTimeoutMs;
    this.turns = 0;
    this.client = null;
    this.transport = null;
  }

  async start() {
    this.transport = new StdioClientTransport({
      command: this.command[0],
      args: this.command.slice(1),
      stderr: "pipe",
    });
    this.client = new Client({ name: "operatorbench", version: "0.1.0" }, { capabilities: {} });
    await this.client.connect(this.transport, { timeoutMs: 120_000 });
  }

  async stop() {
    try {
      await this.client?.close();
    } catch {
      /* already dead */
    }
  }

  /** Raw MCP call — the only place turns are counted. */
  async call(name, args = {}) {
    this.turns += 1;
    const started = Date.now();
    let result;
    try {
      result = await this.client.callTool({ name, arguments: args }, undefined, { timeoutMs: this.callTimeoutMs });
    } catch (err) {
      const message = String(err?.message ?? err);
      throw new ToolCallError(`${name} failed: ${message}`, { raw: err });
    }
    const text = (result?.content ?? [])
      .filter((c) => typeof c?.text === "string")
      .map((c) => c.text)
      .join("\n");
    if (result?.isError) {
      throw new ToolCallError(`${name} returned an error: ${text.slice(0, 500)}`, { code: "TOOL_ERROR", raw: text });
    }
    return { text, result, ms: Date.now() - started };
  }

  imageOnly(result) {
    const image = (result?.content ?? []).find((c) => c?.type === "image");
    return image ?? null;
  }
}

/* ------------------------------------------------------------------ */
/* The default adapter: redhand's tool vocabulary.                     */
/* ------------------------------------------------------------------ */

const SNAPSHOT_LINE =
  /^(\d+) <([a-z0-9]+)(?: \[role=([^\]]+)\])?>\s*(?:"((?:[^"\\]|\\.)*)" )?rect=\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/;

/** Parse redhand's rendered snapshot lines into element records. */
export function parseSnapshotLines(rendered) {
  const elements = [];
  for (const line of rendered.split("\n")) {
    const m = SNAPSHOT_LINE.exec(line);
    if (!m) continue;
    elements.push({
      index: Number(m[1]),
      tag: m[2],
      role: m[3] ?? "",
      text: m[4] ?? "",
      x: Number(m[5]),
      y: Number(m[6]),
      width: Number(m[7]),
      height: Number(m[8]),
    });
  }
  return elements;
}

export class RedhandAdapter {
  constructor(driver) {
    this.driver = driver;
  }

  async snapshot({ diffOnly = false } = {}) {
    const { text } = await this.driver.call("browser_snapshot", diffOnly ? { diffOnly: true } : {});
    return parseSnapshotLines(text);
  }

  async click(index, humanize) {
    const args = { index };
    if (humanize) args.humanize = humanize;
    await this.driver.call("browser_click", args);
  }

  async type(index, text, humanize) {
    const args = { index, text };
    if (humanize) args.humanize = humanize;
    await this.driver.call("browser_type", args);
  }

  async press(key) {
    await this.driver.call("browser_press", { key });
  }

  async scroll(direction, amount = 3) {
    await this.driver.call("browser_scroll", { direction, amount });
  }

  async select(index, value) {
    await this.driver.call("browser_select", { index, value });
  }

  async hover(index, humanize) {
    const args = { index };
    if (humanize) args.humanize = humanize;
    await this.driver.call("browser_hover", args);
  }

  async upload(index, paths) {
    await this.driver.call("browser_upload", { index, paths });
  }

  async evaluate(expression) {
    const { text } = await this.driver.call("browser_evaluate", { expression });
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async waitSettled() {
    await this.driver.call("browser_wait_settled", {});
  }

  async awaitCondition(spec) {
    await this.driver.call("browser_await", spec);
  }

  async navigate(url) {
    /* redhand's navigate is a session-level action reachable via evaluate;
       the harness navigates by calling browser_evaluate with location.href
       through the adapter to stay within the tool surface. */
    await this.driver.call("browser_evaluate", { expression: `location.href = ${JSON.stringify(url)}` });
    await this.driver.call("browser_wait_settled", {});
  }

  async tabs() {
    const { text } = await this.driver.call("browser_tabs", {});
    const tabs = [];
    for (const line of text.split("\n")) {
      const m = /^(\S+) "(.*)" (\S+)$/.exec(line);
      if (m) tabs.push({ targetId: m[1], title: m[2], url: m[3] });
    }
    return tabs;
  }

  async switchTab(targetId) {
    await this.driver.call("browser_switch_tab", { targetId });
  }

  async extract(spec) {
    const { text } = await this.driver.call("browser_extract", spec);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async network(since) {
    const { text } = await this.driver.call("browser_network", since === undefined ? {} : { since });
    const entries = [];
    for (const line of text.split("\n")) {
      const m = /^(\d+) (GET|POST|PUT|PATCH|DELETE) (\d+|\.\.\.) (\S+)$/.exec(line);
      if (m) entries.push({ ts: Number(m[1]), method: m[2], status: m[3], url: m[4] });
    }
    return entries;
  }
}
