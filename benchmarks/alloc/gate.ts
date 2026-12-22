/**
 * Allocation gate: bytes per operation of the hot API on a warm world.
 *
 * Runs repset on Node over the compiled `alloc/*.bench.js` cases, measuring
 * memory alone, then judges each op's bytes against its budget. Exits 0 when
 * every op reads `ok`, 1 otherwise or when repset fails. Run the plain compile
 * first:
 *
 * ```
 * npx tsx scripts/compile-bench.ts plain && npx tsx benchmarks/alloc/gate.ts
 * ```
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runGate } from "./run-gate.js";

/** The repository root, which the config path is relative to. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** repset's command-line entry, run through Node so the gate does not need its bin to be executable. */
const REPSET_CLI = fileURLToPath(new URL("cli.js", import.meta.resolve("repset")));

const REPSET_ARGS = [
  REPSET_CLI,
  "--config",
  "benchmarks/alloc/repset.config.ts",
  "--measure",
  "memory",
  "--output",
  "-",
];

/** Room for the JSON report, which holds every measurement of every case. */
const REPORT_MAX_BYTES = 64 * 1024 * 1024;

process.exitCode = runGate({
  runRepset: () => {
    const child = spawnSync(process.execPath, REPSET_ARGS, {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: REPORT_MAX_BYTES,
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (child.error !== undefined) throw child.error;
    return { status: child.status, stdout: child.stdout };
  },
  print: (text) => {
    process.stdout.write(`${text}\n`);
  },
  printError: (text) => {
    process.stderr.write(`${text}\n`);
  },
});
