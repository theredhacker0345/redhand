import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadOrCreatePairingToken, pairingTokenPath } from "./pairing-store.js";

describe("pairing token store", () => {
  it("persists a token that survives a restart", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-pair-"));
    const env = { HOME: home, USERPROFILE: home } as unknown as NodeJS.ProcessEnv;
    const first = loadOrCreatePairingToken(env);
    const second = loadOrCreatePairingToken(env);
    expect(first).toMatch(/^[0-9a-f]{48}$/);
    expect(second).toBe(first);
    expect(fs.readFileSync(pairingTokenPath(env), "utf8").trim()).toBe(first);
  });

  it("regenerates a corrupt file instead of trusting it", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-pair-"));
    const env = { HOME: home, USERPROFILE: home } as unknown as NodeJS.ProcessEnv;
    fs.mkdirSync(path.join(home, ".redhand"), { recursive: true });
    fs.writeFileSync(pairingTokenPath(env), "not-a-token\n");
    const token = loadOrCreatePairingToken(env);
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.readFileSync(pairingTokenPath(env), "utf8").trim()).toBe(token);
  });

  it("honors an explicit override path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-pair-"));
    const file = path.join(dir, "custom.token");
    const token = loadOrCreatePairingToken({ REDHAND_PAIRING_FILE: file } as unknown as NodeJS.ProcessEnv);
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.readFileSync(file, "utf8").trim()).toBe(token);
  });
});
