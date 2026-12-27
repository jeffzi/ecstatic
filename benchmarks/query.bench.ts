/**
 * Cross-archetype iteration: `query` over every storage holding `Position`, one pass at a time.
 *
 * Every world holds `DEFAULT_N` entities split evenly across the archetypes and nothing else, so
 * the group varies how many storages a pass crosses and how the call names its target, never how
 * many rows it visits.
 */

import { createWorld, query, register, spawnMany } from "ecstatic";
import type { World } from "ecstatic";
import { bench } from "repset";

import { Position, queryArchetypes } from "./archetypes.js";
import { DEFAULT_N, manualBench, warmedBench } from "./helpers.js";

// Accumulated field reads, kept in a module-level sink so V8 cannot elide the passes.
let _sink = 0;

interface QueryCtx {
  world: World;
}

/**
 * Build a world whose only storages are the first `archCount` query archetypes, sharing
 * `DEFAULT_N` default-valued entities evenly.
 *
 * @param archCount - Number of storages the query visits, at most 20; it must divide `DEFAULT_N`.
 * @returns The world; the caller owns it and nothing here releases it.
 */
function makeQueryWorld(archCount: number): QueryCtx {
  const world = createWorld();
  for (const arch of queryArchetypes.slice(0, archCount)) {
    spawnMany(register(world, arch), DEFAULT_N / archCount);
  }
  return { world };
}

// The passes below differ only in how they name their target. Each benchmark hands one of them to
// its timing helper, so two benchmarks over the same number of storages differ in nothing else.

/** Sum `Position.x` with a target built in the call. */
function sumInline({ world }: QueryCtx): void {
  query(world, [Position], (e) => {
    _sink += e.Position.x;
  });
}

const POSITION_TARGET = [Position] as const;

/** Sum `Position.x` with a module-level constant target. */
function sumConst({ world }: QueryCtx): void {
  query(world, POSITION_TARGET, (e) => {
    _sink += e.Position.x;
  });
}

/** Sum `Position.x` with a target built in the call from a function-local component binding. */
function sumLocal({ world }: QueryCtx): void {
  // The local binding is what this pass measures: a literal naming one must be built where the call
  // stands, since code outside the function cannot name the component.
  const component = Position;
  query(world, [component], (e) => {
    _sink += e.Position.x;
  });
}

// `cache_cold` times the first resolution of its target in a world, so every call needs a world
// where that target was never resolved. In the plain suite the timed call reads each storage through
// a view, and the setup's empty pass builds those views outside the timing. In the optimized suite
// both calls are compiled to loops that use no view. The pass is a `query` and not an `each` because
// an optimizer can compile one op and not the other: a compiled `each` would build no view for a
// timed call that stayed a runtime `query`. Its target is its own array: the cache is keyed by the
// target object, so the timed call still misses it.
bench(
  "query/cache_cold",
  manualBench(() => {
    const ctx = makeQueryWorld(20);
    query(ctx.world, [Position], () => {});
    return ctx;
  }, sumInline),
);

bench(
  "query/across_1arch",
  warmedBench(() => makeQueryWorld(1), sumInline),
);

bench(
  "query/across_5arch",
  warmedBench(() => makeQueryWorld(5), sumInline),
);

bench(
  "query/across_10arch",
  warmedBench(() => makeQueryWorld(10), sumInline),
);

bench(
  "query/across_20arch",
  warmedBench(() => makeQueryWorld(20), sumInline),
);

bench(
  "query/across_1arch_const",
  warmedBench(() => makeQueryWorld(1), sumConst),
);

bench(
  "query/across_5arch_const",
  warmedBench(() => makeQueryWorld(5), sumConst),
);

bench(
  "query/across_10arch_const",
  warmedBench(() => makeQueryWorld(10), sumConst),
);

bench(
  "query/across_20arch_const",
  warmedBench(() => makeQueryWorld(20), sumConst),
);

bench(
  "query/across_1arch_local",
  warmedBench(() => makeQueryWorld(1), sumLocal),
);

bench(
  "query/across_20arch_local",
  warmedBench(() => makeQueryWorld(20), sumLocal),
);

function scale(x: number): number {
  return x * 2;
}

// The call to a helper makes this body hazard-bearing, as in `iteration/helper_call`: a call may
// spawn past a storage's capacity and reallocate its columns. Inlining `scale` would make the body
// hazard-free and lose that measurement.
bench(
  "query/helper_call",
  warmedBench(
    () => makeQueryWorld(20),
    ({ world }) => {
      query(world, POSITION_TARGET, (e) => {
        _sink += scale(e.Position.x);
      });
    },
  ),
);
