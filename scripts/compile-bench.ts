/**
 * Compiles the benchmark sources for a repset run: `tsx scripts/compile-bench.ts plain` writes
 * `.bench/plain/`, `tsx scripts/compile-bench.ts optimized` writes `.bench/optimized/`.
 *
 * Exits 0 once every output is written, 1 when the compile fails, and 2 when the argument names no
 * compile; a failure's cause goes to stderr and nothing goes to stdout, so `npm run bench` and
 * `npm run bench:optimized` start no repset run after it.
 */

import { type CompileMode, prepareBench } from "../benchmarks/compile.js";
import { errorMessage } from "./caught.js";

const MODES: ReadonlySet<string> = new Set(["plain", "optimized"]);

/**
 * Narrows a command-line argument to a compile mode.
 *
 * @param value - The argument, `undefined` when none was given.
 * @returns Whether `value` names a compile.
 */
function isCompileMode(value: string | undefined): value is CompileMode {
  return value !== undefined && MODES.has(value);
}

const mode = process.argv[2];
if (isCompileMode(mode)) {
  try {
    await prepareBench(mode);
  } catch (error) {
    process.stderr.write(`compile-bench: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
} else {
  process.stderr.write(
    `compile-bench: expected "plain" or "optimized", got ${JSON.stringify(mode ?? "")}\n`,
  );
  process.exitCode = 2;
}
