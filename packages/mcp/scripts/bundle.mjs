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

await build({
  entryPoints: [path.join(pkgRoot, "src/index.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: path.join(pkgRoot, "dist/index.js"),
  minify: false,
  sourcemap: false,
  packages: "external",
  alias,
  banner: { js: "#!/usr/bin/env node" },
});

console.log("bundled dist/index.js — workspace sources inlined, npm deps external, unminified");
