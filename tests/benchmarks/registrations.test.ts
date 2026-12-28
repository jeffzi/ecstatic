import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { each, register, type Storage, type World } from "ecstatic";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Position, spawnArch, trackedArch, Velocity } from "../../benchmarks/archetypes.js";
import { DEFAULT_N, DT } from "../../benchmarks/helpers.js";
import { FRAME_ARCHETYPES, isStorage, liveValues, setLiveValues } from "./fixtures.js";

/** The name and benchmark of every bench() call the suites made, in call order. */
const benchCalls = vi.hoisted(() => [] as [string, unknown][]);

// Registration is the boundary: capturing the benchmark each suite hands bench() is how a test
// reaches the setup and body registered under a name. The call still reaches repset, which rejects
// a benchmark object it does not know how to time.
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

// Real each() and register(), recorded: which storages a timed body iterates through each(), and
// which archetypes a benchmark's world registers, are what tells an each() benchmark from its
// inlined twin and one world from another.
vi.mock("ecstatic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ecstatic")>();
  return { ...actual, each: vi.fn(actual.each), register: vi.fn(actual.register) };
});

/** Every description `warmedBench` and `manualBench` returned while the suites registered. */
const timingHelperResults = vi.hoisted(() => new Set<unknown>());

// The suites' timing helpers are what the timing tests pin, so a registration that times its body
// any other way escapes them: recording what the helpers return tells each registration's route.
vi.mock("../../benchmarks/helpers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../benchmarks/helpers.js")>();
  const recording =
    <A extends unknown[], R>(make: (...args: A) => R) =>
    (...args: A): R => {
      const description = make(...args);
      timingHelperResults.add(description);
      return description;
    };
  return {
    ...actual,
    warmedBench: recording(actual.warmedBench),
    manualBench: recording(actual.manualBench),
  };
});

const registerMock = vi.mocked(register);
const eachMock = vi.mocked(each);

/**
 * A registered benchmark as a test drives it: a setup that builds a world, a body over it, a
 * teardown that releases it, and whether repset runs setup before every timed call.
 */
interface Description {
  setup: () => { world: World };
  fn: (ctx: unknown) => void;
  teardown: (ctx: unknown) => void;
  setupPerCall?: unknown;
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

/** The timing kind repset applies to `description`: a fresh world per call, or one shared world. */
function timingKind(description: Description): "manual" | "warmed" {
  return description.setupPerCall === true ? "manual" : "warmed";
}

/** The storage `register` most recently returned for `arch`. */
function registeredStorage(arch: unknown): Storage {
  const index = registerMock.mock.calls.findLastIndex(([, candidate]) => candidate === arch);
  const result = registerMock.mock.results[index];
  if (result?.type !== "return") {
    throw new Error("no storage was registered for that archetype");
  }
  return result.value;
}

/** The description the benchmark registered as `name`; throws when there is none. */
function registeredDescription(name: string): Description {
  const description = registered.get(name);
  if (!isDescription(description)) {
    throw new Error(`no benchmark description registered as '${name}'`);
  }
  return description;
}

/** Builds the world of the benchmark registered as `name` and returns one timed call of its body. */
function startRegistered(name: string): () => void {
  const { setup, fn } = registeredDescription(name);
  const ctx = setup();
  return () => {
    fn(ctx);
  };
}

/** The arguments of each each() call `body` makes, in call order. */
function eachCalls(body: () => void): typeof eachMock.mock.calls {
  eachMock.mockClear();
  body();
  return eachMock.mock.calls;
}

/** The callbacks `body` hands to each(), in call order. */
function eachCallbacks(body: () => void): unknown[] {
  return eachCalls(body).map(([, callback]) => callback);
}

/** Each storage's archetype and population in the world benchmark `name` builds. */
function builtPopulations(name: string): Map<unknown, number> {
  const { world } = registeredDescription(name).setup();
  return new Map(
    [...world.storages.values()].map((storage) => [storage.archetype, storage.n] as const),
  );
}

/** The archetypes `body` hands to each(), in call order. */
function eachTargets(body: () => void): unknown[] {
  return eachCalls(body).map(([target]) => (isStorage(target) ? target.archetype : target));
}

await import("../../benchmarks/access.bench.js");
await import("../../benchmarks/entity.bench.js");
await import("../../benchmarks/in-loop.bench.js");
await import("../../benchmarks/iteration.bench.js");
await import("../../benchmarks/many.bench.js");
await import("../../benchmarks/query.bench.js");
await import("../../benchmarks/reference.bench.js");

/** The benchmark each name registered, by name. */
const registered = new Map(benchCalls);

/** Every registered benchmark name, in registration order. */
const REGISTERED_NAMES = [...registered.keys()];

/**
 * The one benchmark that uses up its world without changing any population: it times a target's
 * first resolution in a world, which happens once.
 */
const COLD_BENCH = "query/cache_cold";

/**
 * The benchmarks whose built worlds are recorded. One helper builds every `query/*` world, so one of
 * them stands for the rest.
 */
const BUILT_NAMES = REGISTERED_NAMES.filter(
  (name) => !name.startsWith("query/") || name === "query/across_5arch",
);

/** The benchmarks whose effect is recorded: no `query/*` benchmark changes its world. */
const EFFECT_NAMES = REGISTERED_NAMES.filter((name) => !name.startsWith("query/"));

/** Every benchmark id the suites register today. */
const EXPECTED_IDS = [
  "access/get_1field",
  "access/get_2field",
  "access/get_4field",
  "access/set_1field",
  "access/set_record",
  "entity/alive_check",
  "entity/despawn",
  "entity/spawn_empty",
  "entity/spawn_indirect",
  "entity/spawn_recycle",
  "entity/spawn_with_data",
  "in-loop/despawn",
  "in-loop/despawn_world",
  "in-loop/disable",
  "in-loop/disable_world",
  "in-loop/enable",
  "in-loop/enable_values",
  "in-loop/enable_values_world",
  "in-loop/enable_world",
  "in-loop/get_optional",
  "in-loop/get_optional_world",
  "in-loop/get_required",
  "in-loop/get_required_world",
  "in-loop/has",
  "in-loop/has_any",
  "in-loop/has_any_world",
  "in-loop/has_array",
  "in-loop/has_array_world",
  "in-loop/has_world",
  "in-loop/set_optional",
  "in-loop/set_optional_world",
  "in-loop/set_record",
  "in-loop/set_record_world",
  "in-loop/set_required",
  "in-loop/set_required_world",
  "iteration/deferred_despawn",
  "iteration/each_chained",
  "iteration/each_with_despawn",
  "iteration/frame",
  "iteration/helper_call",
  "iteration/post_churn_throughput",
  "iteration/soa_10field",
  "iteration/soa_1field",
  "iteration/soa_2field",
  "iteration/soa_5field",
  "iteration/throughput",
  "many/despawn",
  "many/despawn_all",
  "many/despawn_half",
  "many/despawn_world",
  "many/spawn_empty",
  "many/spawn_out_reuse",
  "many/spawn_with_data",
  "query/across_10arch",
  "query/across_10arch_const",
  "query/across_1arch",
  "query/across_1arch_const",
  "query/across_1arch_local",
  "query/across_20arch",
  "query/across_20arch_const",
  "query/across_20arch_local",
  "query/across_5arch",
  "query/across_5arch_const",
  "query/cache_cold",
  "query/helper_call",
  "reference/inlined_frame",
  "reference/inlined_throughput",
];

/**
 * Gives every live Velocity a distinct value per row, so a body that reads velocities adds a sum no
 * other combination of its reads can cancel; the built world's `dx: 1, dy: -1` sums to zero.
 */
function varyVelocities(world: World): void {
  for (const storage of world.storages.values()) {
    if (!storage.columns.has(Velocity)) continue;
    const rows = Array.from({ length: storage.n }, (_, row) => row);
    setLiveValues(
      storage,
      Velocity,
      "dx",
      rows.map((row) => (row % 7) + 1),
    );
    setLiveValues(
      storage,
      Velocity,
      "dy",
      rows.map((row) => -(row % 5) - 3),
    );
  }
}

/** Each storage's population, in world order. */
function populations(world: World): number[] {
  return [...world.storages.values()].map((storage) => storage.n);
}

/** A row-weighted checksum of every live value in `storage`. */
function storageChecksum(storage: Storage): number {
  let checksum = 0;
  for (const fields of storage.columns.values()) {
    for (const column of Object.values(fields)) {
      for (let row = 0; row < storage.n; row++) checksum += (row + 1) * Number(column[row]);
    }
  }
  return checksum;
}

/** A row-weighted checksum of the enabled optional components of every live row in `storage`. */
function maskChecksum(storage: Storage): number {
  let checksum = 0;
  for (let row = 0; row < storage.n; row++) checksum += (row + 1) * Number(storage.mask[row]);
  return checksum;
}

/**
 * Digests every storage of a world, so that two worlds or two states of one can be compared.
 *
 * @param world - The world to digest.
 * @returns For each storage, in world order: its population, a row-weighted checksum of every live
 *   value, and a row-weighted checksum of every live row's enabled optional components.
 */
function worldDigest(world: World): [number, number, number][] {
  return [...world.storages.values()].map((storage) => [
    storage.n,
    storageChecksum(storage),
    maskChecksum(storage),
  ]);
}

afterEach(() => {
  eachMock.mockClear();
  registerMock.mockClear();
});

describe("the suites", () => {
  it("register every benchmark id once through bench()", () => {
    const names = benchCalls.map(([name]) => name);

    expect(names.toSorted()).toStrictEqual(EXPECTED_IDS);
  });
});

describe("every registered benchmark", () => {
  it.each(REGISTERED_NAMES)(
    "%s registers a description warmedBench or manualBench made",
    (name) => {
      const description = registered.get(name);

      expect(timingHelperResults.has(description)).toBe(true);
    },
  );

  it.each(REGISTERED_NAMES.filter((name) => name !== COLD_BENCH))(
    "%s is timed warmed exactly when one call leaves every storage's population as built",
    (name) => {
      const description = registeredDescription(name);
      const ctx = description.setup();
      const built = populations(ctx.world);

      description.fn(ctx);

      expect(timingKind(description)).toBe(
        isDeepStrictEqual(populations(ctx.world), built) ? "warmed" : "manual",
      );
    },
  );

  it.each(REGISTERED_NAMES)("%s tears down by destroying the world its setup built", (name) => {
    const { setup, fn, teardown } = registeredDescription(name);
    const ctx = setup();
    fn(ctx);

    teardown(ctx);

    expect(ctx.world.destroyed).toBe(true);
  });

  it.each(BUILT_NAMES)("%s builds the recorded world", (name) => {
    const { setup } = registeredDescription(name);

    const ctx = setup();

    expect(worldDigest(ctx.world)).toMatchSnapshot("built world");
  });

  it.each(EFFECT_NAMES)("%s has the recorded effect in one timed call", (name) => {
    const { setup, fn } = registeredDescription(name);
    const ctx = setup();
    varyVelocities(ctx.world);

    fn(ctx);

    expect(worldDigest(ctx.world)).toMatchSnapshot("effect");
  });
});

/** What a twin benchmark must iterate through each(), and the storage whose Position its timed pass advances. */
interface TwinExpectation {
  name: string;
  eachTargets: readonly unknown[];
  advancedLabel: string;
  advancedArch: unknown;
}

const THROUGHPUT_TWIN = { advancedLabel: "tracked", advancedArch: trackedArch };

const FRAME_TWIN = { advancedLabel: "spawn", advancedArch: spawnArch };

const TWINS: TwinExpectation[] = [
  { name: "iteration/throughput", ...THROUGHPUT_TWIN, eachTargets: [trackedArch] },
  { name: "reference/inlined_throughput", ...THROUGHPUT_TWIN, eachTargets: [] },
  { name: "iteration/frame", ...FRAME_TWIN, eachTargets: FRAME_ARCHETYPES },
  { name: "reference/inlined_frame", ...FRAME_TWIN, eachTargets: [] },
];

describe.each(TWINS)("$name", (expected) => {
  it(`hands each() ${String(expected.eachTargets.length)} targets per timed pass`, () => {
    const body = startRegistered(expected.name);

    const targets = eachTargets(body);

    expect(targets).toHaveLength(expected.eachTargets.length);
    expect(new Set(targets)).toStrictEqual(new Set(expected.eachTargets));
  });

  it(`times a pass that advances ${expected.advancedLabel} Position x by one step`, () => {
    const body = startRegistered(expected.name);
    const storage = registeredStorage(expected.advancedArch);
    const before = liveValues(storage, Position, "x");

    body();

    expect(liveValues(storage, Position, "x")).toStrictEqual(before.map((x) => x + DT));
  });
});

const TWIN_PAIRS = [
  { eachName: "iteration/throughput", inlinedName: "reference/inlined_throughput" },
  { eachName: "iteration/frame", inlinedName: "reference/inlined_frame" },
];

describe.each(TWIN_PAIRS)("$eachName and $inlinedName", ({ eachName, inlinedName }) => {
  it("build worlds with the same storages, populations, and contents", () => {
    const viaEach = registeredDescription(eachName).setup().world;
    const viaInlined = registeredDescription(inlinedName).setup().world;

    expect(builtPopulations(inlinedName)).toStrictEqual(builtPopulations(eachName));
    expect(worldDigest(viaInlined)).toStrictEqual(worldDigest(viaEach));
  });
});

describe("iteration/post_churn_throughput", () => {
  it("times one integration pass over a churned world", () => {
    const body = startRegistered("iteration/post_churn_throughput");
    const storage = registeredStorage(trackedArch);
    const before = liveValues(storage, Position, "x");
    const respawned = before.filter((x) => x === 0);

    body();

    expect(storage.n).toBe(DEFAULT_N);
    expect(respawned.length).toBeGreaterThan(0);
    // Respawned entities carry the default zero Velocity, so the pass leaves them at 0.
    expect(liveValues(storage, Position, "x")).toStrictEqual(
      before.map((x) => (x === 0 ? 0 : x + DT)),
    );
  });
});

const ITERATION_BENCH = fileURLToPath(
  new URL("../../benchmarks/iteration.bench.ts", import.meta.url),
);
const ITERATION_SPEC = fileURLToPath(
  new URL("../../docs/benchmarks/specifications/iteration.md", import.meta.url),
);

/** The section of a benchmark spec headed `## name`, up to the rule that closes it. */
function specSection(spec: string, name: string): string {
  const start = spec.indexOf(`\n## ${name}\n`);
  if (start === -1) {
    throw new Error(`the spec has no section headed '${name}'`);
  }
  const end = spec.indexOf("\n---\n", start);
  return spec.slice(start, end === -1 ? undefined : end);
}

/** The bold labels and table properties a spec section lays out, in order. */
function sectionShape(section: string): string[] {
  return [...section.matchAll(/^(?:\*\*(\w+):\*\*|\| (\w+) +\|)/gm)].map(([, label, property]) =>
    String(label ?? property),
  );
}

describe("iteration/helper_call", () => {
  it("hands each() the tracked storage once per timed pass", () => {
    const body = startRegistered("iteration/helper_call");

    const targets = eachTargets(body);

    expect(targets).toStrictEqual([trackedArch]);
  });

  it("hands each() a callback that calls the module-level advance, which makes the body hazard-bearing", () => {
    const body = startRegistered("iteration/helper_call");

    const source = String(eachCallbacks(body)[0]);

    const callee = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/.exec(source)?.[1];
    expect({
      callee,
      declaredInside: /\b(?:function|const|let|var)\s+advance\b/.test(source),
      declaredAtModuleLevel: /^function advance\(/m.test(readFileSync(ITERATION_BENCH, "utf8")),
    }).toStrictEqual({ callee: "advance", declaredInside: false, declaredAtModuleLevel: true });
  });

  it("times a pass that advances every tracked Position x by its Velocity dx times DT", () => {
    const body = startRegistered("iteration/helper_call");
    const storage = registeredStorage(trackedArch);
    const dx = Array.from({ length: storage.n }, (_, row) => row + 2);
    setLiveValues(storage, Velocity, "dx", dx);
    const before = liveValues(storage, Position, "x");

    body();

    expect(liveValues(storage, Position, "x")).toStrictEqual(
      before.map((x, row) => x + Number(dx[row]) * DT),
    );
  });

  it("builds the world iteration/throughput builds", () => {
    const viaHelper = builtPopulations("iteration/helper_call");
    const viaThroughput = builtPopulations("iteration/throughput");

    expect(viaHelper).toStrictEqual(viaThroughput);
  });

  describe("spec section", () => {
    const spec = readFileSync(ITERATION_SPEC, "utf8");

    it("is listed in the iteration spec's index", () => {
      expect(spec).toContain("\n- [helper_call](#helper_call)\n");
    });

    it("lays out the same labels and properties as throughput's", () => {
      const shape = sectionShape(specSection(spec, "helper_call"));

      expect(shape).toStrictEqual(sectionShape(specSection(spec, "throughput")));
    });

    it("says the helper call makes the body hazard-bearing", () => {
      const section = specSection(spec, "helper_call");

      expect(section).toMatch(/call[^.]*makes (?:this|the) body hazard-bearing/);
    });
  });
});
