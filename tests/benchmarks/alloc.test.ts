import {
  countSources,
  each,
  enable,
  type EntityId,
  setResource,
  type Storage,
  type World,
} from "ecstatic";
import { describe, expect, it, vi } from "vitest";

import {
  ALLOC_BUDGETS,
  allocGatePasses,
  type AllocResult,
  type AllocVerdict,
  EPSILON_BYTES,
  evaluateReport,
  formatAllocReport,
  type RepsetReport,
  type RepsetResult,
} from "../../benchmarks/alloc/budgets.js";
import { type RepsetRun, runGate } from "../../benchmarks/alloc/run-gate.js";
import { Follows, Owner, Score } from "../../benchmarks/archetypes.js";
import { DEFAULT_N } from "../../benchmarks/helpers.js";

/** The name and benchmark of every bench() call the alloc ops made, in call order. */
const benchCalls = vi.hoisted(() => [] as [string, unknown][]);

// Registration is the boundary: capturing the benchmark each op hands bench() is how a test reaches
// the setup and body registered under a case id. Keep forwarding to the real bench() so repset
// still validates every registration the ops make.
vi.mock("repset", async (importOriginal) => {
  const actual = await importOriginal<typeof import("repset")>();
  return {
    ...actual,
    bench: (...args: Parameters<typeof actual.bench>) => {
      const [name, benchmark] = args;
      benchCalls.push([name, benchmark]);
      actual.bench(...args);
    },
  };
});

await import("../../benchmarks/alloc/ops.bench.js");

const registered = new Map(benchCalls);

const BUDGET = 100;
const EPSILON = 8;

/** An "each_all" AllocResult with an ok verdict, with any field replaceable through `overrides`. */
function allocResult(overrides: Partial<AllocResult> = {}): AllocResult {
  return { name: "each_all", measured: 0, budget: 0, verdict: "ok", ...overrides };
}

/** A Node report entry for case `alloc/<op>` reading `bytesPerOp`, with any field replaceable. */
function opResult(
  op: string,
  bytesPerOp: number,
  overrides: Partial<RepsetResult> = {},
): RepsetResult {
  return {
    id: `alloc/${op}`,
    runtime: { name: "node" },
    status: "ok",
    memory: { median: bytesPerOp * DEFAULT_N },
    ...overrides,
  };
}

/** A report holding `results`. */
function reportOf(...results: RepsetResult[]): RepsetReport {
  return { results };
}

/** A report in which every budgeted op reads exactly its budget. */
function onBudgetReport(): RepsetReport {
  return reportOf(...Object.entries(ALLOC_BUDGETS).map(([op, bytes]) => opResult(op, bytes)));
}

/** Non-empty report lines, in order. */
function reportLines(report: string): string[] {
  return report.split("\n").filter((line) => line.trim() !== "");
}

/** A report line's whitespace-separated tokens. */
function lineTokens(line: string): string[] {
  return line.trim().split(/\s+/);
}

/**
 * Whitespace-separated tokens of the line whose first token is `name`.
 * Column padding is presentation, so the tests read
 * tokens rather than exact spacing.
 *
 * @param report - The formatted alloc report.
 * @param name - The op name to look up; matched against each line's first token.
 * @returns The line's whitespace-separated tokens, or `[]` when no line names that op.
 */
function tokensFor(report: string, name: string): string[] {
  const lines = reportLines(report).map(lineTokens);

  return lines.find((tokens) => tokens[0] === name) ?? [];
}

/** A registered benchmark as a test drives it: a setup that builds the op, its body, a teardown. */
interface Description {
  setup: () => unknown;
  fn: (state: unknown) => unknown;
  teardown: (state: unknown) => void;
}

/** Narrows a registered value to a setup, a body, and a teardown. */
function isDescription(value: unknown): value is Description {
  return (
    typeof value === "object" &&
    value !== null &&
    "setup" in value &&
    typeof value.setup === "function" &&
    "fn" in value &&
    typeof value.fn === "function" &&
    "teardown" in value &&
    typeof value.teardown === "function"
  );
}

/** The description registered as case `alloc/<op>`; throws when there is none. */
function registeredOp(op: string): Description {
  const description = registered.get(`alloc/${op}`);
  if (!isDescription(description)) {
    throw new Error(`no benchmark description registered as 'alloc/${op}'`);
  }
  return description;
}

/** Narrows a value to a world: an object holding a storage map. */
function isWorld(value: unknown): value is World {
  return (
    typeof value === "object" &&
    value !== null &&
    "storages" in value &&
    value.storages instanceof Map
  );
}

/** The world an op's setup built; throws when its state holds none. */
function worldOf(state: unknown): World {
  if (typeof state === "object" && state !== null && "world" in state && isWorld(state.world)) {
    return state.world;
  }
  throw new Error("the op's state holds no world");
}

/** The ids of a storage's entities, in row order. */
function rowIds(storage: Storage): EntityId[] {
  const ids: EntityId[] = [];
  each(storage, (view) => {
    ids.push(view.id);
  });
  return ids.toReversed();
}

/** A view slot as plain data: a component's field values, or the slot itself for a tag or a disabled optional. */
function slotReading(slot: unknown, fields: readonly string[]): unknown {
  if (typeof slot !== "object" || slot === null) {
    return slot;
  }
  return fields.map((field) => Reflect.get(slot, field));
}

/**
 * What a test reads of a storage, id-free: its entity count and, per row, every component slot
 * (which optionals the entity carries, and their field values) and how many sources link to the
 * entity through `Owner` and `Follows`, the only relations the alloc worlds register.
 *
 * @param world - The world that owns `storage`.
 * @param storage - The storage to read.
 * @returns The storage's archetype id, entity count, and one reading per row in row order.
 */
function storageReading(world: World, storage: Storage) {
  const comps = [...storage.archetype.components, ...storage.archetype.optionals];
  const rows: unknown[] = [];
  each(storage, (view) => {
    rows.push({
      slots: comps.map((comp) => slotReading(view[comp.__ecstatic_name], comp.__ecstatic_fields)),
      sources: [Owner, Follows].map((rel) => countSources(world, rel, view.id)),
    });
  });
  return { archetype: storage.id, count: storage.n, rows: rows.toReversed() };
}

/** What a test reads of a world, id-free: every storage's reading and every resource's values. */
function worldReading(world: World) {
  return {
    storages: [...world.storages.values()].map((storage) => storageReading(world, storage)),
    resources: [...world.resources].map(([id, values]) => [id, { ...values }]),
  };
}

/** Gives a world non-zero readings: every non-relation optional enabled on even rows, and a set Score. */
function primeReadings(world: World): void {
  for (const storage of world.storages.values()) {
    const optionals = storage.archetype.optionals.filter((comp) => !("isRelation" in comp));
    const evenRows = rowIds(storage).filter((_, row) => row % 2 === 0);
    for (const id of evenRows) {
      for (const comp of optionals) {
        enable(world, id, comp);
      }
    }
  }
  setResource(world, Score, { value: 3, combo: 2 });
}

describe("ALLOC_BUDGETS", () => {
  it("gives every gated op a finite non-negative byte budget", () => {
    const invalid = Object.entries(ALLOC_BUDGETS).filter(
      ([, bytes]) => !Number.isFinite(bytes) || bytes < 0,
    );

    expect(invalid).toStrictEqual([]);
  });

  it("gates the iteration, access and entity hot paths", () => {
    const gated = new Set(Object.keys(ALLOC_BUDGETS));

    const missing = ["each_all", "get_1field", "spawn_despawn"].filter((op) => !gated.has(op));

    expect(missing).toStrictEqual([]);
  });
});

describe("EPSILON_BYTES", () => {
  it("tolerates a single tagged-pointer slot of measurement noise", () => {
    expect(EPSILON_BYTES).toBe(EPSILON);
  });
});

describe("alloc ops", () => {
  it("registers a case alloc/<op> for every budgeted op", () => {
    const missing = Object.keys(ALLOC_BUDGETS).filter((op) => !registered.has(`alloc/${op}`));

    expect(missing).toStrictEqual([]);
  });

  describe("when an op reads values", () => {
    const readingOps = [
      "each_all",
      "each_filtered",
      "query_hot",
      "get_1field",
      "get_2field",
      "has",
      "has_any",
      "alive",
      "resource_get",
      "rel_get_target",
      "rel_count_sources",
      "rel_has_sources",
      "rel_query_sources",
      "rel_get_sources",
    ];

    it.each(readingOps)(
      "%s returns the same non-zero reading on its second call as on its first",
      (op) => {
        const { setup, fn, teardown } = registeredOp(op);
        const state = setup();
        primeReadings(worldOf(state));

        const first = fn(state);
        const second = fn(state);
        teardown(state);

        expect(first).toBeTruthy();
        expect(second).toBe(first);
      },
    );
  });

  describe("when an op's body undoes what it changes", () => {
    const restoringOps = [
      "enable",
      "disable",
      "enable_data",
      "rel_link",
      "rel_unlink",
      "rel_link_with_data",
      "spawn_despawn",
      "spawn_despawn_many",
      "spawn_despawn_many_out",
      "rel_spawn_despawn",
    ];

    it.each(restoringOps)("%s leaves its world as its setup built it, call after call", (op) => {
      const { setup, fn, teardown } = registeredOp(op);
      const state = setup();
      const world = worldOf(state);
      const built = worldReading(world);

      fn(state);
      const afterFirst = worldReading(world);
      fn(state);
      const afterSecond = worldReading(world);
      teardown(state);

      expect([afterFirst, afterSecond]).toStrictEqual([built, built]);
    });
  });

  describe("when an op's body writes fixed values", () => {
    const writingOps = ["set_record", "resource_set"];

    it.each(writingOps)("%s leaves its world on its second call as on its first", (op) => {
      const { setup, fn, teardown } = registeredOp(op);
      const state = setup();
      const world = worldOf(state);

      fn(state);
      const afterFirst = worldReading(world);
      fn(state);
      const afterSecond = worldReading(world);
      teardown(state);

      expect(afterSecond).toStrictEqual(afterFirst);
    });
  });
});

describe("evaluateReport", () => {
  describe("when a budgeted op is measured", () => {
    const verdictCases: { label: string; measured: number; verdict: AllocVerdict }[] = [
      {
        label: "one byte above the epsilon ceiling",
        measured: BUDGET + EPSILON + 1,
        verdict: "over",
      },
      { label: "exactly at the epsilon ceiling", measured: BUDGET + EPSILON, verdict: "ok" },
      { label: "exactly on budget", measured: BUDGET, verdict: "ok" },
      { label: "exactly at the epsilon floor", measured: BUDGET - EPSILON, verdict: "ok" },
      {
        label: "one byte below the epsilon floor",
        measured: BUDGET - EPSILON - 1,
        verdict: "slack",
      },
    ];

    it.each(verdictCases)(
      "reports $verdict for a per-op reading $label",
      ({ measured, verdict }) => {
        const results = evaluateReport(
          reportOf(opResult("each_all", measured)),
          { each_all: BUDGET },
          EPSILON,
        );

        expect(results).toStrictEqual([{ name: "each_all", measured, budget: BUDGET, verdict }]);
      },
    );
  });

  describe("when a budgeted op has no usable reading", () => {
    const unmeasuredCases: { label: string; report: RepsetReport }[] = [
      { label: "absent from the report", report: reportOf() },
      {
        label: "whose case failed",
        report: reportOf(opResult("each_all", BUDGET, { status: "failed" })),
      },
      {
        label: "whose memory was not measured",
        report: reportOf(opResult("each_all", BUDGET, { memory: null })),
      },
      {
        label: "whose memory median is null",
        report: reportOf(opResult("each_all", BUDGET, { memory: { median: null } })),
      },
    ];

    it.each(unmeasuredCases)("reports unmeasured for an op $label", ({ report: input }) => {
      const results = evaluateReport(input, { each_all: BUDGET }, EPSILON);

      expect(results).toStrictEqual([
        { name: "each_all", measured: undefined, budget: BUDGET, verdict: "unmeasured" },
      ]);
    });
  });

  it("reports unbudgeted for an alloc case that has no budget", () => {
    const results = evaluateReport(reportOf(opResult("each_all", 42)), {}, EPSILON);

    expect(results).toStrictEqual([
      { name: "each_all", measured: 42, budget: undefined, verdict: "unbudgeted" },
    ]);
  });

  it("ignores a case outside alloc/", () => {
    const results = evaluateReport(
      reportOf(opResult("each_all", 42, { id: "iteration/each_all" })),
      {},
      EPSILON,
    );

    expect(results).toStrictEqual([]);
  });

  it("orders budgeted ops by the budget table, then unbudgeted ops by report order", () => {
    const results = evaluateReport(
      reportOf(
        opResult("zeta", 1),
        opResult("get_1field", 0),
        opResult("alpha", 2),
        opResult("each_all", 0),
      ),
      { each_all: 0, get_1field: 0, has: 0 },
      EPSILON,
    );

    expect(results.map((result) => result.name)).toStrictEqual([
      "each_all",
      "get_1field",
      "has",
      "zeta",
      "alpha",
    ]);
  });
});

describe("allocGatePasses", () => {
  const gateCases: { label: string; results: AllocResult[]; passes: boolean }[] = [
    { label: "no results at all", results: [], passes: true },
    {
      label: "only ok verdicts",
      results: [allocResult(), allocResult({ name: "has" })],
      passes: true,
    },
    {
      label: "an over verdict",
      results: [allocResult(), allocResult({ name: "has", measured: 64, verdict: "over" })],
      passes: false,
    },
    {
      label: "a slack verdict",
      results: [allocResult({ budget: 64, verdict: "slack" })],
      passes: false,
    },
    {
      label: "an unbudgeted verdict",
      results: [allocResult({ budget: undefined, verdict: "unbudgeted" })],
      passes: false,
    },
    {
      label: "an unmeasured verdict",
      results: [allocResult({ measured: undefined, verdict: "unmeasured" })],
      passes: false,
    },
  ];

  it.each(gateCases)("returns $passes for $label", ({ results, passes }) => {
    expect(allocGatePasses(results)).toBe(passes);
  });
});

describe("formatAllocReport", () => {
  it("renders name, measured bytes, budget and verdict for a measured op", () => {
    const report = formatAllocReport([
      allocResult({ name: "each_all", measured: 24, budget: 32, verdict: "slack" }),
    ]);

    expect(tokensFor(report, "each_all")).toStrictEqual(["each_all", "24", "32", "slack"]);
  });

  const dashCases: { label: string; result: AllocResult; expectedTokens: string[] }[] = [
    {
      label: "a missing measurement",
      result: allocResult({ name: "has", measured: undefined, budget: 16, verdict: "unmeasured" }),
      expectedTokens: ["has", "-", "16", "unmeasured"],
    },
    {
      label: "a missing budget",
      result: allocResult({ name: "alive", measured: 8, budget: undefined, verdict: "unbudgeted" }),
      expectedTokens: ["alive", "8", "-", "unbudgeted"],
    },
  ];

  it.each(dashCases)("renders a dash for $label", ({ result, expectedTokens }) => {
    const report = formatAllocReport([result]);

    expect(tokensFor(report, result.name)).toStrictEqual(expectedTokens);
  });

  it("renders one line per op, in result order, above the closing line", () => {
    const report = formatAllocReport([
      allocResult({ name: "each_all" }),
      allocResult({ name: "has" }),
      allocResult({ name: "alive" }),
    ]);

    const opNames = reportLines(report)
      .slice(0, -1)
      .map((line) => lineTokens(line)[0]);

    expect(opNames).toStrictEqual(["each_all", "has", "alive"]);
  });

  const passCases: { label: string; results: AllocResult[] }[] = [
    { label: "no results at all", results: [] },
    { label: "only ok verdicts", results: [allocResult(), allocResult({ name: "has" })] },
  ];

  it.each(passCases)("closes with a pass line for $label", ({ results }) => {
    const report = formatAllocReport(results);

    expect(reportLines(report).at(-1)).toBe("alloc gate: pass");
  });

  it("closes with a fail line naming every non-ok op in result order", () => {
    const report = formatAllocReport([
      allocResult({ name: "each_all", measured: 64, verdict: "over" }),
      allocResult({ name: "has" }),
      allocResult({ name: "alive", budget: 64, verdict: "slack" }),
      allocResult({ name: "spawn_despawn", budget: undefined, verdict: "unbudgeted" }),
      allocResult({ name: "rel_link", measured: undefined, verdict: "unmeasured" }),
    ]);

    expect(reportLines(report).at(-1)).toBe(
      "alloc gate: FAIL — each_all, alive, spawn_despawn, rel_link",
    );
  });
});

describe("runGate", () => {
  /** Gate io whose repset run returns `run`, recording what the gate prints to each stream. */
  function recordingIo(run: RepsetRun) {
    const printed: string[] = [];
    const errors: string[] = [];
    return {
      printed,
      errors,
      io: {
        runRepset: () => run,
        print: (text: string) => printed.push(text),
        printError: (text: string) => errors.push(text),
      },
    };
  }

  it("exits 0 after printing a passing verdict table when every op is ok", () => {
    const { printed, io } = recordingIo({ status: 0, stdout: JSON.stringify(onBudgetReport()) });

    const exitCode = runGate(io);

    expect(exitCode).toBe(0);
    expect(reportLines(printed.join("\n")).at(-1)).toBe("alloc gate: pass");
  });

  it("exits 1 after printing a failing verdict table when an op is not ok", () => {
    const overReport = reportOf(
      ...onBudgetReport().results.filter((result) => result.id !== "alloc/each_all"),
      opResult("each_all", (ALLOC_BUDGETS["each_all"] ?? 0) + EPSILON_BYTES + 1),
    );
    const { printed, io } = recordingIo({ status: 0, stdout: JSON.stringify(overReport) });

    const exitCode = runGate(io);

    expect(exitCode).toBe(1);
    expect(reportLines(printed.join("\n")).at(-1)).toBe("alloc gate: FAIL — each_all");
  });

  it("exits 1 with repset's exit status on stderr and no verdict when repset fails", () => {
    const { printed, errors, io } = recordingIo({
      status: 130,
      stdout: JSON.stringify(onBudgetReport()),
    });

    const exitCode = runGate(io);

    expect(exitCode).toBe(1);
    expect(errors).toStrictEqual([expect.stringContaining("130")]);
    expect(printed).toStrictEqual([]);
  });

  /** Repset's stdout for a report whose results are one ok entry and then `entry`. */
  function reportWithEntry(entry: object): string {
    return JSON.stringify({ results: [opResult("each_all", 0), entry] });
  }

  /** The message JSON.parse throws for `text`; throws when `text` parses. */
  function parseFailure(text: string): string {
    try {
      JSON.parse(text);
    } catch (error) {
      if (error instanceof Error) {
        return error.message;
      }
    }
    throw new Error(`'${text}' parses as JSON`);
  }

  /** The lines the gate prints to stderr when repset exits 0 after printing `stdout`. */
  function gateErrors(stdout: string): string[] {
    const { errors, io } = recordingIo({ status: 0, stdout });
    runGate(io);
    return errors;
  }

  const NOT_JSON = "banana";

  const NO_RESULTS_LIST = JSON.stringify({ results: "banana" });

  const malformedEntryCases: { label: string; stdout: string }[] = [
    {
      label: "holding an entry without an id",
      stdout: reportWithEntry({ ...opResult("has", 0), id: undefined }),
    },
    {
      label: "holding an entry whose runtime has no name",
      stdout: reportWithEntry({ ...opResult("has", 0), runtime: {} }),
    },
    {
      label: "holding an entry whose status is not a string",
      stdout: reportWithEntry({ ...opResult("has", 0), status: 0 }),
    },
    {
      label: "holding an entry whose memory is neither null nor an object",
      stdout: reportWithEntry({ ...opResult("has", 0), memory: "banana" }),
    },
    {
      label: "holding an entry whose memory median is neither a number nor null",
      stdout: reportWithEntry({ ...opResult("has", 0), memory: { median: "banana" } }),
    },
  ];

  const shapeErrorCases = [
    { label: "JSON without a results list", stdout: NO_RESULTS_LIST },
    ...malformedEntryCases,
  ];

  const unreadableCases = [{ label: "not JSON", stdout: NOT_JSON }, ...shapeErrorCases];

  it.each(unreadableCases)(
    "exits 1 with one line on stderr and no verdict when the report is $label",
    ({ stdout }) => {
      const { printed, errors, io } = recordingIo({ status: 0, stdout });

      const exitCode = runGate(io);

      expect(exitCode).toBe(1);
      expect(errors).toHaveLength(1);
      expect(printed).toStrictEqual([]);
    },
  );

  it("puts the parse error's message on stderr when the report is not JSON", () => {
    const errors = gateErrors(NOT_JSON);

    expect(errors).toStrictEqual([expect.stringContaining(parseFailure(NOT_JSON))]);
  });

  it("puts a shape error on stderr, not the parse error's line, when the report has no results list", () => {
    const parseErrorLines = gateErrors(NOT_JSON);

    const errors = gateErrors(NO_RESULTS_LIST);

    expect(errors).toHaveLength(1);
    expect(errors).not.toStrictEqual(parseErrorLines);
  });

  it.each(malformedEntryCases)(
    "names the malformed entry's index on stderr when the report is $label",
    ({ stdout }) => {
      const errors = gateErrors(stdout);

      expect(errors).toStrictEqual([expect.stringContaining("results[1]")]);
    },
  );

  const unmeasuredEntryCases: { label: string; memory: { median: null } | null }[] = [
    { label: "no memory", memory: null },
    { label: "a null memory median", memory: { median: null } },
  ];

  it.each(unmeasuredEntryCases)(
    "prints the verdict table reading unmeasured for an entry with $label",
    ({ memory }) => {
      const report = reportOf(
        ...onBudgetReport().results.filter((result) => result.id !== "alloc/has"),
        opResult("has", 0, { memory }),
      );
      const { printed, errors, io } = recordingIo({ status: 0, stdout: JSON.stringify(report) });

      const exitCode = runGate(io);

      expect(exitCode).toBe(1);
      expect(errors).toStrictEqual([]);
      expect(tokensFor(printed.join("\n"), "has").at(-1)).toBe("unmeasured");
    },
  );
});
