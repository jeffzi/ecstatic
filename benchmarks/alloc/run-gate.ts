/**
 * The allocation gate's run: read the report of one repset run, judge it against the budgets, and
 * print the verdict.
 *
 * Kept apart from `gate.ts`, which spawns repset at load, so the run can be checked with repset's
 * run injected.
 */

import { errorMessage } from "../../scripts/caught.js";
import {
  ALLOC_BUDGETS,
  allocGatePasses,
  EPSILON_BYTES,
  evaluateReport,
  formatAllocReport,
  type RepsetReport,
  type RepsetResult,
} from "./budgets.js";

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
