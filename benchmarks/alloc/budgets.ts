/**
 * Pure logic of the allocation gate: the per-op byte budgets, the comparison of
 * a repset report against them, and the rendering of the verdict report.
 *
 * Nothing here measures anything or touches the process — repset measures, and
 * the gate entry point runs it. Keeping the decisions separate from the
 * measurement is what makes them testable.
 */

import { DEFAULT_N } from "../helpers.js";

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
  // `set(storage, id, Comp, record)` walks the record with `Object.entries`,
  // which allocates the entries array and one pair per field.
  set_record: 192,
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
  // source; `getSources` skips the callback but not the entries. The 16 bytes
  // per op dropped from the old budget of 80 came from the shared `sink`
  // boxing `e.id`, not from the reverse map.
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
