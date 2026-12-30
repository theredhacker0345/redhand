import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { RedhandError } from "@redhand/core";

export interface ExtensionInstall {
  /** The stable folder the user's unpacked extension points at. */
  folder: string;
  /** Version of the extension files now on disk. */
  version: string;
  /** True when this call replaced the files (version changed). */
  updated: boolean;
  /** False when no packaged extension is available (binary-only install —
   *  point the user at the release zip instead). */
  available: boolean;
}

let cachedSource: string | null = null;

function bridgeDistSource(): string | null {
  if (cachedSource !== null) return cachedSource;
  /* dist/index.js and bridge-dist/ are siblings inside the npm package;
     in a repo checkout the sync script fills the same sibling path. */
  const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bridge-dist");
  cachedSource = fs.existsSync(path.join(candidate, "manifest.json")) ? candidate : null;
  return cachedSource;
}

function readManifestVersion(folder: string): string | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8")) as { version?: string };
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

const EXTENSION_FILES = [
  "manifest.json",
  "popup.html",
  path.join("dist", "background.js"),
  path.join("dist", "popup.js"),
  path.join("icons", "icon16.png"),
  path.join("icons", "icon32.png"),
  path.join("icons", "icon128.png"),
];

/** Write the packaged extension files into the STABLE folder the user's
 *  unpacked extension points at — replacing them whenever the packaged
 *  version differs. Chrome cannot auto-reload an unpacked extension;
 *  this keeps the one human step (a reload click) to a version diff
 *  instead of a folder hunt. Returns honest availability so binary-only
 *  installs can say exactly that. */
export function installExtensionFiles(targetFolder?: string): ExtensionInstall {
  const folder = targetFolder ?? path.join(os.homedir(), ".redhand", "bridge");
  const source = bridgeDistSource();
  if (source === null) {
    return { folder, version: "unknown", updated: false, available: false };
  }
  const version = readManifestVersion(source) ?? "unknown";
  const current = readManifestVersion(folder);
  if (current === version && fs.existsSync(path.join(folder, "background.js"))) {
    return { folder, version, updated: false, available: true };
  }
  try {
    for (const file of EXTENSION_FILES) {
      const from = path.join(source, file);
      if (!fs.existsSync(from)) { continue; }
      const to = path.join(folder, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
    return { folder, version, updated: current !== null, available: true };
  } catch (err) {
    throw new RedhandError(
      "VALIDATION",
      `cannot write the bridge extension to ${folder}: ${err instanceof Error ? err.message : String(err)}` + " — update the unpacked extension manually from the release zip",
    );
  }
}
