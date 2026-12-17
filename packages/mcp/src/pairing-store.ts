import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Pairing-token store: the bridge hub's token survives server restarts, so
 * the extension pairs ONCE and stays paired. The file lives next to the
 * user's other redhand state, holds only the token (never a URL), and is
 * written 0600 where the platform honors it.
 */

const TOKEN_PATTERN = /^[0-9a-f]{48}$/;

/** Token file location (override with REDHAND_PAIRING_FILE). */
export function pairingTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["REDHAND_PAIRING_FILE"];
  if (override !== undefined && override !== "") return override;
  return path.join(env["HOME"] ?? env["USERPROFILE"] ?? ".", ".redhand", "pairing-token");
}

/**
 * Load the persisted token, or generate + persist a fresh one.
 * A corrupt or malformed file is regenerated (it is a random secret, never
 * user-authored data, so nothing recoverable is lost).
 */
export function loadOrCreatePairingToken(env: NodeJS.ProcessEnv = process.env): string {
  const file = pairingTokenPath(env);
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (TOKEN_PATTERN.test(existing)) {
      return existing;
    }
  } catch {
    /* first run or unreadable file — fall through to generation */
  }
  const fresh = randomBytes(24).toString("hex");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${fresh}\n`, { mode: 0o600 });
    try {
      /* Windows ignores mode in writeFileSync options — chmod is best-effort. */
      fs.chmodSync(file, 0o600);
    } catch {
      /* best-effort hardening only */
    }
  } catch {
    /* unwritable home — the token still works for this process lifetime */
  }
  return fresh;
}
