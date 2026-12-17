#!/usr/bin/env node
/**
 * `redhand` executable entry. The bin runs this file, which calls run()
 * unconditionally — library consumers import @redhand/cli (index.js) and
 * never execute the CLI by accident, with no argv sniffing anywhere.
 */
import { RedhandError } from "@redhand/core";
import { run } from "./index.js";

run(process.argv.slice(2)).catch((err: unknown) => {
  const message = err instanceof RedhandError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
  process.stderr.write(`redhand: ${message}\n`);
  process.exit(1);
});
