import http from "node:http";
import crypto from "node:crypto";
import { pages } from "./pages.mjs";

/**
 * OperatorBench fixture server.
 *
 * Two ORIGINS on purpose: the main app and the frame host bind different
 * ports, so iframes pulled from the frame host are genuinely cross-origin —
 * OOPiF piercing gets tested against a real boundary, not a simulation.
 *
 * Ground truth lives here, in the server's state store. Tasks are verified
 * against what the SERVER received (form payloads, upload checksums,
 * answered ids) — never against what the page happens to display. A tool
 * suite passes a task only when the right bytes arrived at the right
 * endpoint, which is exactly what "an operator did the job" means.
 */

const UPLOAD_DIR_DEFAULT = "bench-state";

export function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    return { _raw: raw.toString("utf8").slice(0, 2000) };
  }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
  });
  res.end(data);
}

export class FixtureState {
  constructor(nonce) {
    this.nonce = nonce;
    this.reset();
  }

  reset() {
    this.registrations = [];
    this.logins = [];
    this.wizard = [];
    this.answers = [];
    this.uploads = [];
    this.purchases = [];
    this.toggles = {};
    this.frameClicks = [];
  }

  /** Full sanitized state snapshot — the verification surface. */
  truth() {
    return {
      nonce: this.nonce,
      registrations: this.registrations,
      logins: this.logins,
      wizard: this.wizard,
      answers: this.answers,
      uploads: this.uploads,
      purchases: this.purchases,
      toggles: this.toggles,
      frameClicks: this.frameClicks,
    };
  }
}

/**
 * Boot the fixture origins. Returns { close, state, urls } where urls.main
 * and urls.frames are the two distinct origins used by the task pages.
 */
export async function startFixtureServer({ port = 8791, framePort = port + 1, nonce } = {}) {
  const state = new FixtureState(nonce);
  const urls = { main: `http://127.0.0.1:${port}`, frames: `http://127.0.0.1:${framePort}` };

  const record = (bucket) => async (req, res) => {
    const body = await readJson(req);
    state[bucket].push({ ...body, ts: Date.now() });
    sendJson(res, 200, { ok: true });
  };

  const main = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const path = url.pathname;
    if (req.method === "POST" && path === "/api/register") return record("registrations")(req, res);
    if (req.method === "POST" && path === "/api/login") return record("logins")(req, res);
    if (req.method === "POST" && path === "/api/wizard") return record("wizard")(req, res);
    if (req.method === "POST" && path === "/api/purchase") return record("purchases")(req, res);
    if (req.method === "POST" && path === "/api/answer") return record("answers")(req, res);
    if (req.method === "POST" && path === "/api/toggle") {
      const body = await readJson(req);
      state.toggles[body.control] = body.value;
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/api/upload") {
      const body = await readJson(req);
      const bytes = Buffer.from(String(body.contentBase64 ?? ""), "base64");
      state.uploads.push({
        name: body.name,
        bytes: bytes.length,
        sha256: sha256(bytes),
        field: body.field,
        ts: Date.now(),
      });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/state") return sendJson(res, 200, state.truth());
    if (req.method === "POST" && path === "/reset") {
      state.reset();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && path.startsWith("/task/")) {
      const task = path.slice("/task/".length);
      const builder = pages[task];
      if (!builder) return sendJson(res, 404, { error: `no fixture page "${task}"` });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(builder.html({ nonce: state.nonce, urls }));
      return;
    }
    sendJson(res, 404, { error: `no route ${req.method} ${path}` });
  });

  /* Frame origin: serves only frame documents + the frame's own endpoints. */
  const frames = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${framePort}`);
    const path = url.pathname;
    if (req.method === "POST" && path === "/frame/register") return record("frameClicks")(req, res);
    if (req.method === "POST" && path === "/api/answer") return record("answers")(req, res);
    if (req.method === "GET" && path.startsWith("/frame/")) {
      const task = path.slice("/frame/".length);
      const builder = pages[task];
      if (!builder || !builder.frame) return sendJson(res, 404, { error: `no frame page "${task}"` });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(builder.frame({ nonce: state.nonce, urls }));
      return;
    }
    sendJson(res, 404, { error: `no frame route ${req.method} ${path}` });
  });

  await new Promise((resolve, reject) => {
    main.once("error", reject);
    main.listen(port, "127.0.0.1", resolve);
  });
  await new Promise((resolve, reject) => {
    frames.once("error", reject);
    frames.listen(framePort, "127.0.0.1", resolve);
  });

  return {
    state,
    urls,
    async close() {
      await Promise.all([
        new Promise((r) => main.close(r)),
        new Promise((r) => frames.close(r)),
      ]);
    },
  };
}
