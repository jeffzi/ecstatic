import { isDeepStrictEqual } from "node:util";

import { each, type Storage, type World } from "ecstatic";
import { afterEach, describe, expect, it, vi } from "vitest";

import { trackedArch, Velocity } from "../../benchmarks/archetypes.js";
import { FRAME_ARCHETYPES, isStorage, setLiveValues } from "./fixtures.js";
import { type Description, registeredDescription, registeredNames } from "./repset-capture.js";

// Capturing the benchmark each suite hands bench() is how a test reaches the setup and body
// registered under a name.
vi.mock("repset", async (importOriginal) => {
  const { capturingRepset } = await import("./repset-capture.js");
  return capturingRepset(await importOriginal<typeof import("repset")>());
});

// Real each(), recorded: which storages a timed body iterates through each() is what tells an
// each() benchmark from its inlined twin.
vi.mock("ecstatic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ecstatic")>();
  return { ...actual, each: vi.fn(actual.each) };
});

const eachMock = vi.mocked(each);

/** The timing kind repset applies to `description`: a fresh world per call, or one shared world. */
function timingKind(description: Description): "manual" | "warmed" {
  return description.setupPerCall === true ? "manual" : "warmed";
}

/** The archetypes `body` hands to each(), in call order. */
function eachTargets(body: () => void): unknown[] {
  eachMock.mockClear();
  body();
  return eachMock.mock.calls.map(([target]) => (isStorage(target) ? target.archetype : target));
}

await import("../../benchmarks/access.bench.js");
await import("../../benchmarks/entity.bench.js");
await import("../../benchmarks/in-loop.bench.js");
await import("../../benchmarks/iteration.bench.js");
await import("../../benchmarks/many.bench.js");
await import("../../benchmarks/query.bench.js");
await import("../../benchmarks/reference.bench.js");
await import("../../benchmarks/storage-list.bench.js");

/** Every registered benchmark name, in registration order. */
const REGISTERED_NAMES = registeredNames();

/**
 * The one benchmark that uses up its world without changing any population: it times a target's
 * first resolution in a world, which happens once.
 */
const COLD_BENCH = "query/cache_cold";

/** The storage-list benchmarks that only read, so no effect below shows the world they build. */
const STORAGE_LIST_READS = [
  "storage-list/across_2arch",
  "storage-list/across_2arch_separate",
  "storage-list/across_4arch",
  "storage-list/across_4arch_separate",
  "storage-list/helper_call",
  "storage-list/helper_call_separate",
];

/**
 * The benchmarks whose built world is recorded, because no effect below shows it. The storage-list
 * reads are each listed, though they share builders: each names its own builder, and comparing the
 * rows a pair visits does not show a storage that neither visits.
 */
const BUILT_NAMES = [
  "access/get_1field",
  "entity/alive_check",
  "many/despawn_world",
  "query/across_5arch",
  ...STORAGE_LIST_READS,
];

/** A benchmark timed warmed and one timed with a fresh world per call. */
const TEARDOWN_NAMES = ["access/get_1field", "entity/despawn"];

/** The benchmarks whose timed call reads values, or copies equal ones, so the world shows no effect. */
const NO_EFFECT =
  /^(?:query\/|access\/get_|entity\/alive_check$|in-loop\/(?:get|has)|iteration\/(?:each_chained$|soa_)|storage-list\/(?:across|helper))/u;

/** The benchmarks whose effect is recorded. */
const EFFECT_NAMES = REGISTERED_NAMES.filter((name) => !NO_EFFECT.test(name));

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
  eachMock.mockReset();
});

describe("every registered benchmark", () => {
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

  it.each(TEARDOWN_NAMES)("%s tears down by destroying the world its setup built", (name) => {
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

/** What a twin benchmark must iterate through each(). */
interface TwinExpectation {
  name: string;
  expected: readonly unknown[];
}

const TWINS: TwinExpectation[] = [
  { name: "iteration/throughput", expected: [trackedArch] },
  { name: "reference/inlined_throughput", expected: [] },
  { name: "iteration/frame", expected: FRAME_ARCHETYPES },
  { name: "reference/inlined_frame", expected: [] },
];

describe("a benchmark with an inlined twin", () => {
  it.each(TWINS)(
    "$name hands each() $expected.length targets per timed pass",
    ({ name, expected }) => {
      const { setup, fn } = registeredDescription(name);
      const ctx = setup();

      const targets = eachTargets(() => {
        fn(ctx);
      });

      expect(targets).toHaveLength(expected.length);
      expect(new Set(targets)).toStrictEqual(new Set(expected));
    },
  );
});

/** The storage-list benchmarks timed as one call, each with a `_separate` counterpart. */
const LIST_NAMES = REGISTERED_NAMES.filter(
  (name) => name.startsWith("storage-list/") && !name.endsWith("_separate"),
);

/**
 * Stands in for a view or one of its records, logging every access before making it.
 *
 * @param target - The view, or one of its records.
 * @param log - Gains one entry per access: whether it reads or writes, and the property.
 * @returns The stand-in. It proxies an empty object, not `target`: a view's required slots are
 *   read-only properties, and a proxy may not answer another value for one of its own target's.
 */
function logged(target: object, log: unknown[]): object {
  return new Proxy(
    {},
    {
      get(_, key) {
        log.push(`get ${String(key)}`);
        const value: unknown = Reflect.get(target, key);
        return typeof value === "object" && value !== null ? logged(value, log) : value;
      },
      set(_, key, value) {
        log.push(`set ${String(key)}`);
        return Reflect.set(target, key, value);
      },
    },
  );
}

/** What one timed call of `name` does through each(): every row it visits, by id, and every access. */
async function visits(name: string): Promise<unknown[]> {
  const actual = await vi.importActual<typeof import("ecstatic")>("ecstatic");
  const log: unknown[] = [];
  const { setup, fn } = registeredDescription(name);
  const ctx = setup();
  eachMock.mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback !== "function") throw new Error(`${name} passes each() no callback`);
    const visit = (view: { id: number }): void => {
      log.push(view.id);
      Reflect.apply(callback, undefined, [logged(view, log)]);
    };
    Reflect.apply(actual.each, undefined, [...args.slice(0, -1), visit]);
  });
  fn(ctx);
  return log;
}

describe("a storage-list benchmark", () => {
  it.each(LIST_NAMES)(
    "%s visits the rows its _separate counterpart visits, in order, and reads and writes the same fields",
    async (name) => {
      const listed = await visits(name);

      const separate = await visits(`${name}_separate`);

      expect(listed).not.toHaveLength(0);
      expect(listed).toStrictEqual(separate);
    },
  );
});
