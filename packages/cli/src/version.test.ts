import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLI_VERSION } from "./version.js";

/**
 * Version drift guard: the CLI banner, the published MCP package and the
 * bridge extension must all carry the release version. This failed silently
 * before 0.3.0 — `redhand version` printed 0.1.0 while packages shipped 0.2.x.
 */

interface JsonLike {
  version?: string;
}

function readJson(path: string): JsonLike {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as JsonLike;
}

describe("version sync", () => {
  it("CLI version matches the published MCP package", () => {
    expect(CLI_VERSION).toBe(readJson("../../mcp/package.json").version);
  });

  it("CLI version matches the bridge extension manifest", () => {
    expect(CLI_VERSION).toBe(readJson("../../../bridge/manifest.json").version);
  });

  it("CLI version matches the bridge package", () => {
    expect(CLI_VERSION).toBe(readJson("../../../bridge/package.json").version);
  });

  it("prints the version banner in the documented shape", () => {
    expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
