/* Assemble packages/mcp/bridge-dist/ — the complete loadable extension —
 *  from the bridge workspace (compiled worker + manifest + popup + icons).
 *  Runs on pack (prepack) so the published npm package ships the extension
 *  the hub can keep fresh in the user's stable folder. */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..");
const bridgeRoot = path.resolve(pkg, "..", "..", "bridge");
const out = path.join(pkg, "bridge-dist");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(path.join(bridgeRoot, "dist", "background.js"), path.join(out, "dist", "background.js"), { recursive: true });
cpSync(path.join(bridgeRoot, "dist", "popup.js"), path.join(out, "dist", "popup.js"));
for (const file of ["manifest.json", "popup.html"]) {
  cpSync(path.join(bridgeRoot, file), path.join(out, file));
}
cpSync(path.join(bridgeRoot, "icons"), path.join(out, "icons"), { recursive: true });
/* flatten: the extension folder expects background.js / popup.js at its root */
console.log("bridge-dist synced from the bridge workspace");