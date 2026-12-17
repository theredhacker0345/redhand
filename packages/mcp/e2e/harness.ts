import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { CdpClient } from "@redhand/core";
import { BrowserSession } from "../src/session.js";

/**
 * Real-CDP integration harness (tagged @integration, RUN_INTEGRATION=1).
 *
 * Launches a headless Chromium with --remote-debugging-port and drives it
 * through the production attach path — BrowserSession.connect({ port }) —
 * against fixture pages served over loopback HTTP. No automation framework
 * sits in between: the same CDP wiring the MCP server uses in the field.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(HERE, "..", "fixtures");

/** Candidate Chromium executables per platform (env override wins). */
export function findChromium(): string | null {
  const fromEnv = process.env["REDHAND_CHROME_PATH"];
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }
  const candidates =
    process.platform === "win32"
      ? [
          `${process.env["ProgramFiles"] ?? "C:\\Program Files"}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env["LOCALAPPDATA"] ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env["ProgramFiles"] ?? "C:\\Program Files"}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
          `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Microsoft\\Edge\\Application\\msedge.exe`,
          `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
            "/snap/bin/chromium",
          ];
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // unreadable candidate — try the next one
    }
  }
  return null;
}

export interface BrowserHandle {
  session: BrowserSession;
  port: number;
  /** Host the debug endpoint actually bound (LAN interface on some builds). */
  host: string;
  close: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object") {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("no free port")));
      }
    });
    server.on("error", reject);
  });
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Launch a headless Chromium + attach through the REAL CDP discovery path.
 *
 * Field reality: some Windows Chromium builds (Brave 159 observed) bind the
 * debug port to the LAN interface instead of 127.0.0.1 — the harness parses
 * the "DevTools listening on" line and falls back across candidate hosts,
 * exactly the situation REDHAND_CDP_HOST exists for. */
export async function launchBrowser(): Promise<BrowserHandle> {
  const executable = findChromium();
  if (!executable) {
    throw new Error(
      "no Chromium executable found — set REDHAND_CHROME_PATH (integration harness)",
    );
  }
  const port = await freePort();
  const userDataDir = mkdtempSync(path.join(tmpdir(), "redhand-e2e-"));
  const args = [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--window-size=1280,900",
    // Fixture pages are plain http:// loopback — keep Brave/Chromium from
    // upgrading them to https:// (which fails with no TLS server present),
    // and keep Chrome 142+ Local Network Access checks from blocking
    // headless navigation to the loopback fixture server (nobody can answer
    // a permission prompt in headless — this is why CI e2e failed).
    "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstModeV2,LocalNetworkAccessChecks",
    "about:blank",
  ];
  if (process.platform === "linux") {
    args.unshift("--no-sandbox", "--disable-dev-shm-usage");
  }
  const proc: ChildProcess = spawn(executable, args, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let devtoolsLine = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    if (devtoolsLine === "") {
      const match = /DevTools listening on (ws:\/\/[^/\s]+)/.exec(chunk.toString());
      if (match) {
        devtoolsLine = match[1] ?? "";
      }
    }
  });
  const candidates = [parsedHost(devtoolsLine), "127.0.0.1", ...lanHosts()];
  const deadline = Date.now() + 30_000;
  let workingHost: string | null = null;
  let lastError: unknown = null;
  while (Date.now() < deadline && workingHost === null) {
    for (const host of candidates) {
      if (!host) {
        continue;
      }
      try {
        await CdpClient.discover(port, host);
        workingHost = host;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (workingHost === null) {
      await sleep(250);
    }
  }
  if (workingHost === null) {
    killTree(proc);
    await cleanupDir(userDataDir);
    throw new Error(
      `headless Chromium did not expose CDP on port ${port} (tried hosts: ${candidates.filter(Boolean).join(", ")}): ${String(lastError)}`,
    );
  }
  const session = await BrowserSession.connect({ port, host: workingHost });
  /* Attach the about:blank tab BEFORE any navigation — probeLoopback (and
     every test) assumes an attached tab. Without this the harness failed
     with 'No tab attached' on both loopback forms and looked like an
     environment block. */
  await session.ensureAttached();
  return {
    session,
    port,
    host: workingHost,
    close: async () => {
      await session.detach().catch(() => undefined);
      killTree(proc);
      await sleep(400);
      await cleanupDir(userDataDir);
    },
  };
}

function parsedHost(devtoolsUrl: string): string | null {
  if (!devtoolsUrl) {
    return null;
  }
  const match = /^ws:\/\/([^:/]+)[:/]/.exec(devtoolsUrl);
  return match?.[1] ?? null;
}

function lanHosts(): string[] {
  const out: string[] = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        out.push(net.address);
      }
    }
  }
  return out;
}

async function cleanupDir(dir: string): Promise<void> {
  // Windows keeps files open briefly after the kill — retry, never throw:
  // a leftover temp dir is harmless, a failed test run is not.
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(500);
    }
  }
}

function killTree(proc: ChildProcess): void {
  if (proc.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    proc.kill("SIGKILL");
  }
}

export interface FixtureServer {
  origin: string;
  url: (file: string) => string;
  close: () => Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

/**
 * Serve the fixtures over loopback HTTP. Special routes:
 *  - /files/report.csv — Content-Disposition: attachment (download fixture)
 *  - paths under /tt/ — served with a require-trusted-types-for CSP header
 *  - {{OTHER}} in HTML is replaced with `crossOrigin` (frames fixture)
 *
 * hostForm matters: some Windows Chromium builds (Brave 159 observed) reject
 * IPv4-literal URLs (ERR_ADDRESS_INVALID) while [::1]/localhost load fine, so
 * the harness probes which loopback form the browser accepts (probeLoopback).
 */
export async function serveFixtures(hostForm: string, crossOrigin?: string): Promise<FixtureServer> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === "/files/report.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="report.csv"',
      });
      res.end("id,name\n1,Ada\n2,Bob\n");
      return;
    }
    let file = pathname === "/" ? "/shadow.html" : pathname;
    let headers: Record<string, string> = {};
    if (file.startsWith("/tt/")) {
      file = file.slice("/tt".length);
      headers = {
        "Content-Security-Policy": "require-trusted-types-for 'script'",
      };
    }
    const absolute = path.join(FIXTURES_DIR, path.normalize(file).replace(/^([.][.][/\\])+/, ""));
    if (!absolute.startsWith(FIXTURES_DIR) || !existsSync(absolute) || !statSync(absolute).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    let body = readFileSync(absolute);
    if (crossOrigin !== undefined && file.endsWith(".html")) {
      body = Buffer.from(body.toString("utf8").replaceAll("{{OTHER}}", crossOrigin));
    }
    /* no-store: fixture edits must never be masked by browser heuristic caching
       (ephemeral ports can repeat across runs — this bit us once already). */
    res.writeHead(200, {
      ...headers,
      "Content-Type": MIME[path.extname(absolute)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(body);
  });
  const port = await freePort();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostForm, () => resolve());
  });
  const host = hostForm === "::1" ? `[::1]` : hostForm;
  const origin = `http://${host}:${port}`;
  return {
    origin,
    url: (file: string) => `${origin}${file}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * Which loopback address form can THIS browser actually load? Some Windows
 * Chromium builds refuse IPv4 literals (ERR_ADDRESS_INVALID). Returns "::1"
 * or "127.0.0.1" — whatever the running browser accepts first.
 */
export async function probeLoopback(session: BrowserSession): Promise<string> {
  const forms: Array<{ host: string; origin: (port: number) => string }> = [
    { host: "::1", origin: (p) => `http://[::1]:${p}/` },
    { host: "127.0.0.1", origin: (p) => `http://127.0.0.1:${p}/` },
  ];
  const notes: string[] = [];
  for (const form of forms) {
    const probe = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("redhand-loopback-probe");
    });
    const port = await freePort();
    try {
      await new Promise<void>((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(port, form.host, () => resolve());
      });
      await session.navigate(form.origin(port));
      const body = await session.evaluate("document.body ? document.body.innerText.slice(0, 40) : ''");
      if (String(body).includes("redhand-loopback-probe")) {
        return form.host;
      }
      notes.push(`${form.host}: navigated, body=${JSON.stringify(String(body).slice(0, 40))}, url=${await session.evaluate("location.href")}`);
    } catch (err) {
      notes.push(`${form.host}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await new Promise<void>((resolve) => probe.close(() => resolve()));
    }
  }
  throw new Error(
    `browser cannot load any loopback address form (::1, 127.0.0.1) — integration harness cannot serve fixtures\n  ${notes.join("\n  ")}`,
  );
}
