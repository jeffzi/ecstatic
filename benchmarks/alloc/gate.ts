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

import { errorMessage } from "../../scripts/caught.js";
import { DEFAULT_N } from "../worlds.js";

/** The repository root, which the config path is relative to. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const REPSET_ARGS = [
  "--config",
  "benchmarks/alloc/repset.config.ts",
  "--measure",
  "memory",
  "--output",
  "-",
];

/** Room for the JSON report, which holds every measurement of every case. */
const REPORT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Bytes allocated per operation that each gated op is allowed.
 *
 * A budget of `0` means the op must not allocate at all on a warm world. A
 * non-zero budget pins an allocation the gate measured at the time the
 * budget was written; its comment names the cause when it is known and calls
 * it a baseline otherwise. Budgets ratchet down only: an op that measures
 * under its budget by more than `EPSILON_BYTES` fails as slack, and the fix
 * is to lower the budget in the same commit. Never raise one to silence a
 * regression.
 */
export const ALLOC_BUDGETS: Readonly<Record<string, number>> = {
  each_all: 0,
  each_filtered: 0,
  query_hot: 0,
  get_1field: 0,
  get_2field: 0,
  set_1field: 0,
  set_record: 0,
  has: 0,
  has_any: 0,
  alive: 0,
  enable: 0,
  disable: 0,
  enable_data: 0,
  spawn_despawn: 0,
  // `spawnMany` without `out` returns a fresh id array — inherent to the call.
  spawn_despawn_many: 29,
  spawn_despawn_many_out: 0,
  resource_get: 0,
  resource_set: 0,
  resource_reset: 0,
  // `link` inserts the source into the target's reverse-map bucket, a `Map`
  // entry per link; `unlink` deletes it, so the pair pays the insert.
  rel_link: 86,
  rel_link_with_data: 86,
  rel_unlink: 86,
  rel_get_target: 0,
  rel_count_sources: 0,
  rel_has_sources: 0,
  // Iterating a reverse-map bucket destructures `Map` entries, one pair per
  // source; `getSources` skips the callback but not the entries.
  rel_query_sources: 64,
  rel_get_sources: 64,
  // Spawning with a required relation inserts the source into the target's
  // reverse-map bucket, a `Map` entry per link; the despawn deletes it, so
  // the pair pays the insert.
  rel_spawn_despawn: 86,
};

/**
 * Half-width of the band around a budget that still counts as `ok`.
 *
 * One tagged-pointer slot: on a warm world an allocation-free op reads a zero
 * delta, so the band only has to absorb single-slot noise. Widening it hides
 * real regressions.
 */
export const EPSILON_BYTES = 8;

/** How one op's measurement compares to its budget. */
export type AllocVerdict = "ok" | "over" | "slack" | "unbudgeted" | "unmeasured";

/** One op's place in the gate: what it measured, what it may spend, and the call. */
export interface AllocResult {
  name: string;
  measured: number | undefined;
  budget: number | undefined;
  verdict: AllocVerdict;
}

function bandVerdict(measured: number, budget: number, epsilon: number): AllocVerdict {
  if (measured > budget + epsilon) {
    return "over";
  }

  if (measured < budget - epsilon) {
    return "slack";
  }

  return "ok";
}

function budgetedResult(
  name: string,
  budget: number,
  measured: number | undefined,
  epsilon: number,
): AllocResult {
  return {
    name,
    measured,
    budget,
    verdict: measured === undefined ? "unmeasured" : bandVerdict(measured, budget, epsilon),
  };
}

/** The prefix of every gated op's case id; the rest of the id is the op's budget-table name. */
const ALLOC_CASE_PREFIX = "alloc/";

/** One entry of a repset JSON report's `results`: the fields the gate reads. */
export interface RepsetResult {
  readonly id: string;
  readonly runtime: { readonly name: string };
  readonly status: string;
  /** `null` when memory was not measured or the case failed; `median` is `null` when no sample pair was clean. */
  readonly memory: { readonly median: number | null } | null;
}

/** A repset JSON report: the fields the gate reads. */
export interface RepsetReport {
  readonly results: readonly RepsetResult[];
}

/**
 * Bytes per op one report entry read.
 *
 * @param result - A report entry of an `alloc/` case.
 * @returns The case's `memory.median` divided by `DEFAULT_N`, since every op's timed call runs the
 * op `DEFAULT_N` times; `undefined` when the case failed or has no memory median.
 */
function bytesPerOp(result: RepsetResult): number | undefined {
  const median = result.status === "ok" ? result.memory?.median : undefined;
  return median == null ? undefined : median / DEFAULT_N;
}

/**
 * Judge a repset report against a budget table.
 *
 * @param report - A repset JSON report; only its `alloc/<op>` cases are read, each as op `<op>`.
 * @param budgets - Allowed bytes per operation keyed by op name; a case whose op is missing here is
 * reported `unbudgeted`.
 * @param epsilon - Half-width in bytes of the band around each budget that still counts as `ok`;
 * a measurement exactly `epsilon` away from its budget on either side is still `ok`.
 * @returns One result per op in the union of the budgeted ops and the report's `alloc/` cases: the
 * budgeted ops in budget-table order first, then the unbudgeted ones in report order. A budgeted op
 * absent from the report, whose case failed, or whose memory median is missing is `unmeasured`.
 */
export function evaluateReport(
  report: RepsetReport,
  budgets: Readonly<Record<string, number>>,
  epsilon: number,
): AllocResult[] {
  const measurements = new Map<string, number | undefined>();
  for (const result of report.results) {
    if (result.id.startsWith(ALLOC_CASE_PREFIX)) {
      measurements.set(result.id.slice(ALLOC_CASE_PREFIX.length), bytesPerOp(result));
    }
  }

  const results = Object.entries(budgets).map(([name, budget]) =>
    budgetedResult(name, budget, measurements.get(name), epsilon),
  );

  for (const [name, measured] of measurements) {
    if (!Object.hasOwn(budgets, name)) {
      results.push({ name, measured, budget: undefined, verdict: "unbudgeted" });
    }
  }

  return results;
}

/**
 * Decide the gate's overall verdict.
 *
 * @param results - Per-op verdicts from `evaluateReport`.
 * @returns `true` only when every verdict is `ok`, so `unbudgeted` and `unmeasured` fail too;
 * an empty run passes.
 */
export function allocGatePasses(results: readonly AllocResult[]): boolean {
  return results.every((result) => result.verdict === "ok");
}

const MISSING = "-";

function cell(value: number | undefined): string {
  return value === undefined ? MISSING : String(value);
}

function columnWidth(cells: readonly string[]): number {
  return Math.max(0, ...cells.map((text) => text.length));
}

/**
 * Render the results as one line per op — name, measured bytes/op, budget,
 * verdict — closed by a line stating the gate outcome and, on failure, naming
 * every non-`ok` op.
 *
 * @param results - Per-op verdicts from `evaluateReport`, rendered in the order given.
 * @returns The report text with columns padded to the widest cell, `-` for a missing measurement
 * or budget, and no trailing newline; the caller prints it.
 */
export function formatAllocReport(results: readonly AllocResult[]): string {
  const nameWidth = columnWidth(results.map((result) => result.name));
  const measuredWidth = columnWidth(results.map((result) => cell(result.measured)));
  const budgetWidth = columnWidth(results.map((result) => cell(result.budget)));

  const lines = results.map((result) => {
    const name = result.name.padEnd(nameWidth);
    const measured = cell(result.measured).padStart(measuredWidth);
    const budget = cell(result.budget).padStart(budgetWidth);

    return `${name}  ${measured}  ${budget}  ${result.verdict}`;
  });

  const failing = results.filter((result) => result.verdict !== "ok");
  const closing =
    failing.length === 0
      ? "alloc gate: pass"
      : `alloc gate: FAIL — ${failing.map((result) => result.name).join(", ")}`;

  return [...lines, closing].join("\n");
}

/** How one repset run ended: its exit status, `null` when a signal ended it, and its stdout. */
export interface RepsetRun {
  readonly status: number | null;
  readonly stdout: string;
}

/** Injected side of `runGate`: repset's run, and where the gate's stdout and stderr lines go. */
export interface GateIo {
  /** Runs repset with the JSON report on stdout. */
  readonly runRepset: () => RepsetRun;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Narrows a report entry's `memory`.
 *
 * @param value - The entry's `memory`.
 * @returns Whether `value` is `null` or an object whose `median` is a number or `null`.
 */
function isMemory(value: unknown): value is RepsetResult["memory"] {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  const median = value["median"];
  return median === null || typeof median === "number";
}

/**
 * Narrows a report entry to the fields the gate reads.
 *
 * @param value - One entry of the report's `results`.
 * @returns Whether `value` holds a string `id`, a `runtime` with a string `name`, a string
 * `status`, and a `memory` that `isMemory` accepts.
 */
function isResult(value: unknown): value is RepsetResult {
  if (!isRecord(value)) return false;
  const runtime = value["runtime"];
  return (
    typeof value["id"] === "string" &&
    isRecord(runtime) &&
    typeof runtime["name"] === "string" &&
    typeof value["status"] === "string" &&
    "memory" in value &&
    isMemory(value["memory"])
  );
}

/**
 * Reads repset's JSON report.
 *
 * @param text - What repset printed on stdout.
 * @returns The report, holding every entry of its `results`.
 * @throws SyntaxError when `text` is not JSON.
 * @throws Error when the JSON holds no `results` list, or an entry of it lacks a field the gate
 * reads.
 */
function parseReport(text: string): RepsetReport {
  const report: unknown = JSON.parse(text);
  if (
    typeof report !== "object" ||
    report === null ||
    !("results" in report) ||
    !Array.isArray(report.results)
  ) {
    throw new Error("the report holds no results list");
  }
  const results: unknown[] = report.results;
  const malformed = results.findIndex((result) => !isResult(result));
  if (malformed !== -1) {
    throw new Error(`results[${String(malformed)}] is not a repset result`);
  }
  return { results: results.filter(isResult) };
}

/**
 * Runs repset, then judges its report against `ALLOC_BUDGETS`.
 *
 * @param io - Repset's run, and the sinks for stdout and stderr text.
 * @returns The process exit code: 0 after printing the verdict table when every op reads `ok`, 1
 * after printing it otherwise; 1 with no verdict, and the cause on stderr, when repset exits
 * non-zero or its report cannot be read.
 * @throws Error propagated from `io.runRepset` when repset cannot be started.
 */
export function runGate(io: GateIo): number {
  const run = io.runRepset();
  if (run.status !== 0) {
    io.printError(`alloc gate: repset exited with status ${String(run.status)}`);
    return 1;
  }

  let report: RepsetReport;
  try {
    report = parseReport(run.stdout);
  } catch (error) {
    io.printError(`alloc gate: cannot read repset's report: ${errorMessage(error)}`);
    return 1;
  }

  const results = evaluateReport(report, ALLOC_BUDGETS, EPSILON_BYTES);
  io.print(formatAllocReport(results));
  return allocGatePasses(results) ? 0 : 1;
}

if (import.meta.main) {
  // Run through Node so the gate does not need repset's bin to be executable.
  const cli = fileURLToPath(new URL("cli.js", import.meta.resolve("repset")));
  process.exitCode = runGate({
    runRepset: () => {
      const child = spawnSync(process.execPath, [cli, ...REPSET_ARGS], {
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
}
