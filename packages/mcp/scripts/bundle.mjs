/**
 * bundle.mjs — build the publishable single-file server for redhand-mcp.
 *
 * Inlines ONLY the @redhand workspace sources (core, executor, humanize) so
 * the npm package does not need to vendor or publish them. All real npm
 * dependencies stay external and are declared in package.json — the tarball
 * ships no node_modules, no minified code, nothing opaque.
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");

fs.rmSync(path.join(pkgRoot, "dist"), { recursive: true, force: true });

const alias = {
  "@redhand/core": path.join(repoRoot, "packages/core/src/index.ts"),
  "@redhand/humanize": path.join(repoRoot, "packages/humanize/src/index.ts"),
  "@redhand/executor": path.join(repoRoot, "packages/executor/src/index.ts"),
};

const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: false,
  sourcemap: false,
  packages: "external",
  alias,
};

/* dist/index.js — library entry (imports have no side effects).
   dist/bin.js  — executable entry (the npm bin; runs main unconditionally).
   Keeping them apart removes the argv-sniffing heuristic entirely. */
await build({
  ...shared,
  entryPoints: [path.join(pkgRoot, "src/index.ts")],
  outfile: path.join(pkgRoot, "dist/index.js"),
});

await build({
  ...shared,
  entryPoints: [path.join(pkgRoot, "src/bin.ts")],
  outfile: path.join(pkgRoot, "dist/bin.js"),
  banner: { js: "#!/usr/bin/env node" },
});

console.log("bundled dist/index.js (library) + dist/bin.js (executable) — workspace sources inlined, npm deps external, unminified");
