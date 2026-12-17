/**
 * redhand-mcp executable entry. The published `redhand-mcp` bin runs this
 * file, which starts the server unconditionally — library consumers import
 * `redhand-mcp` (index.js) and never trigger a server by accident, with no
 * argv sniffing anywhere. The shebang is added by the bundler banner.
 */
import { RedhandError } from "@redhand/core";
import { main } from "./index.js";

main().catch((err: unknown) => {
  const message = err instanceof RedhandError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
  process.stderr.write(`redhand fatal: ${message}\n`);
  process.exit(1);
});
