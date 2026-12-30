import {
  createWorld,
  despawnMany,
  destroyWorld,
  type EntityId,
  register,
  type Storage,
  spawn,
  spawnMany,
  type World,
} from "ecstatic";
import type { Benchmark } from "repset";

import {
  bgArch,
  chainArch,
  queryArchetypes,
  soa1Arch,
  soa2Arch,
  soa5Arch,
  soa10Arch,
  spawnArch,
  tagArch,
  trackedArch,
} from "./archetypes.js";
import { GENERATION } from "./generation.js";
import { mulberry32, shuffle } from "./random.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Total population is this multiple of N: 1 tracked entity per 4 background ones. */
const WORLD_MULTIPLIER = 5;

/** Fixed timestep, so movement integration matches a 60 Hz frame. */
export const DT = 1 / 60;

export const DEFAULT_N = 1000;

/** Seed for every world build — benchmarks must lay entities out identically on every run. */
const SEED = 42;

const GENERATION_PATTERN = /^[1-9]\d*$/;

// An entity id carries 10 generation bits, so a slot has generations 1 to 1023 and then wraps
// back to 1. Keep this in step with the id layout: the compiled package does not export its own
// bound.
const MAX_GENERATION = 1023;

// ---------------------------------------------------------------------------
// Generation switch
// ---------------------------------------------------------------------------

/** A `BENCH_GENERATION` value the suite cannot build worlds at. */
export class GenerationError extends Error {
  override name = "GenerationError";
}

/**
 * Parse the `BENCH_GENERATION` environment switch.
 *
 * The switch selects the generation every tracked entity id of a benchmark
 * world sits at, so the suite can time ids whose generation bits are set
 * rather than only freshly allocated ones.
 *
 * @param raw - Value of `BENCH_GENERATION` as the environment holds it; `undefined` when unset.
 * @returns The requested generation, or `1` — a world of never-recycled slots — when `raw` is
 * `undefined`.
 * @throws GenerationError when `raw` is anything but a base-10 integer from 1 to 1023, the highest
 * generation a slot reaches before it wraps; the empty string, a sign, a fraction, and trailing
 * characters are all rejected.
 */
export function parseGeneration(raw: string | undefined): number {
  if (raw === undefined) {
    return 1;
  }
  const generation = Number(raw);
  if (!GENERATION_PATTERN.test(raw) || generation > MAX_GENERATION) {
    throw new GenerationError(
      `BENCH_GENERATION must be an integer from 1 to ${MAX_GENERATION}, got "${raw}"`,
    );
  }
  return generation;
}

// ---------------------------------------------------------------------------
// World creation
// ---------------------------------------------------------------------------

/**
 * Create a generator on the suite's fixed seed, so every world lays out identically.
 *
 * @returns A fresh mulberry32 generator yielding floats in `[0, 1)`; every call to this function
 * starts the same sequence over from the beginning.
 */
export function benchRandom(): () => number {
  return mulberry32(SEED);
}

/**
 * Constraint for the archetype a bench world is built around, recovered from
 * the storage type: the descriptor type itself is not part of the package's
 * export surface, so it cannot be named directly here.
 */
type AnyArchetype = Storage["archetype"];

export interface BenchCtx<A extends AnyArchetype> {
  world: World;
  tracked: EntityId[];
  trackedStorage: Storage<A>;
  n: number;
}

interface CreateOpts {
  /** Skip the 4N background entities, isolating the tracked archetype. */
  noBackground?: boolean;
}

/**
 * Build a pre-populated world: N tracked entities carrying Position/Velocity,
 * plus 4N background entities of an unrelated archetype unless suppressed.
 *
 * The population is always `DEFAULT_N` tracked entities. The suite runs no
 * entity-count sweeps, and taking the count as a parameter would let one
 * benchmark quietly measure a different world than the rest.
 *
 * `GENERATION` (`generation.ts`) selects the generation of the tracked ids:
 * 1 in the sources, the `BENCH_GENERATION` value in a compiled suite. At `1`,
 * every slot is fresh and the freelist is empty. Above `1`, the tracked slots
 * are recycled until every tracked id sits at that generation, and
 * `DEFAULT_N` free slots at the same generation stay on the freelist, so a
 * benchmark that spawns into the tracked storage draws recycled slots too.
 * Background entities stay at generation 1 either way.
 *
 * @param opts - `noBackground: true` skips the 4N background entities, isolating the tracked
 * archetype; the default builds them.
 * @returns The world, its tracked storage, and `n` (always `DEFAULT_N`); the caller owns the
 * world and nothing here releases it. `tracked` holds the N ids shuffled so index order does not
 * match row order — random-access benchmarks would otherwise walk the storage front to back and
 * measure a prefetch-friendly pattern no real workload has.
 */
export function benchCreateWorld(opts: CreateOpts = {}): BenchCtx<typeof trackedArch> {
  const n = DEFAULT_N;
  const rand = benchRandom();

  const world = createWorld();
  const trackedStorage = register(world, trackedArch);
  const bgStorage = register(world, bgArch);

  if (opts.noBackground !== true) {
    const bgCount = n * (WORLD_MULTIPLIER - 1);
    for (let i = 0; i < bgCount; i++) {
      spawn(bgStorage);
    }
  }

  ageSlots(trackedStorage, n);

  const tracked: EntityId[] = [];
  for (let i = 1; i <= n; i++) {
    tracked.push(
      spawn(trackedStorage, {
        Position: { x: i, y: i * 2 },
        Velocity: { dx: 1, dy: -1 },
      }),
    );
  }

  shuffle(tracked, rand);

  return { world, tracked, trackedStorage, n };
}

/**
 * Make the next `measured + DEFAULT_N` spawns into the storage's world come out at `GENERATION`.
 *
 * A slot's generation advances on despawn and a first spawn yields generation
 * 1, so that many slots are spawned and despawned `GENERATION - 1` times and
 * left on the freelist. Generation 1 takes no rounds: the storage and the
 * freelist are untouched, and the next spawns claim fresh slots.
 *
 * The freelist belongs to the world and hands out the last freed slot first,
 * so call this once per world, before spawning any measured entity: a second
 * call would age the same slots past `GENERATION`.
 *
 * @param storage - Storage the slots are aged through, holding no entities yet; it is left empty
 * again.
 * @param measured - Number of measured entities the world will hold, across all its storages; the
 * `DEFAULT_N` slots aged on top of them stay free for the benchmarks that spawn.
 */
function ageSlots(storage: Storage, measured: number): void {
  const ids: EntityId[] = [];
  for (let round = 1; round < GENERATION; round++) {
    spawnMany(storage, measured + DEFAULT_N, ids);
    despawnMany(storage, ids);
  }
}

/**
 * Build the world the throughput benchmarks run over: `benchCreateWorld` with no background
 * population.
 *
 * `iteration/throughput`, `iteration/post_churn_throughput`, `iteration/helper_call` and the
 * inlined twin of `iteration/throughput` all take their world from here, so they cannot drift
 * onto different worlds.
 *
 * @returns The world, its tracked storage, the shuffled tracked ids, and `n` (always
 * `DEFAULT_N`); the caller owns the world and nothing here releases it.
 */
export function makeThroughputWorld(): BenchCtx<typeof trackedArch> {
  return benchCreateWorld({ noBackground: true });
}

/**
 * Build a world holding nothing but `DEFAULT_N` default-valued entities of one archetype, every one
 * at `GENERATION`.
 *
 * @param arch - Archetype to register and spawn from; it must declare no required relation,
 * since every entity is spawned with no overrides.
 * @returns The world and the registered storage for `arch`; the caller owns the world and nothing
 * here releases it.
 * @throws Error in checked mode when `arch` declares a required relation.
 */
export function makeBareWorld<A extends AnyArchetype>(
  arch: A,
): { world: World; storage: Storage<A> } {
  const world = createWorld();
  ageSlots(register(world, arch), DEFAULT_N);
  return { world, storage: registerDefaults(world, arch) };
}

/**
 * Build a world whose only storages are the first `archCount` query archetypes, sharing
 * `DEFAULT_N` default-valued entities evenly, every one at `GENERATION`.
 *
 * @param archCount - Number of storages the query visits, at most 20; it must divide `DEFAULT_N`.
 * @returns The world; the caller owns it and nothing here releases it.
 * @throws Error when `archCount` does not divide `DEFAULT_N`.
 */
export function makeQueryWorld(archCount: number): { world: World } {
  const { world } = makeStorageListWorld(queryArchetypes.slice(0, archCount));
  return { world };
}

/**
 * Build a world whose only storages are those of `archetypes`, sharing `DEFAULT_N` default-valued
 * entities evenly, every one at `GENERATION`.
 *
 * @param archetypes - The archetypes to register, in order; their number must divide `DEFAULT_N`,
 * and none may declare a required relation, since every entity is spawned with no overrides.
 * @returns The world, and the id of every entity, storage by storage in the order of `archetypes`,
 * each storage's in row order; the caller owns the world and nothing here releases it.
 * @throws Error when the number of archetypes does not divide `DEFAULT_N`, and in checked mode when
 * an archetype declares a required relation.
 */
export function makeStorageListWorld(archetypes: readonly AnyArchetype[]): {
  world: World;
  ids: EntityId[];
} {
  const world = createWorld();
  const ids: EntityId[] = [];
  for (const [index, arch] of archetypes.entries()) {
    const storage = register(world, arch);
    if (index === 0) {
      ageSlots(storage, DEFAULT_N);
    }
    ids.push(...spawnMany(storage, DEFAULT_N / archetypes.length));
  }
  return { world, ids };
}

const FRAME_STORAGES = 9;

/** The frame world and its nine storages, each holding `DEFAULT_N` default-valued entities. */
export interface FrameCtx {
  world: World;
  tracked: Storage<typeof trackedArch>;
  bg: Storage<typeof bgArch>;
  spawn: Storage<typeof spawnArch>;
  tag: Storage<typeof tagArch>;
  chain: Storage<typeof chainArch>;
  soa1: Storage<typeof soa1Arch>;
  soa2: Storage<typeof soa2Arch>;
  soa5: Storage<typeof soa5Arch>;
  soa10: Storage<typeof soa10Arch>;
}

/**
 * Build the world a frame of systems runs over: nine archetypes, `DEFAULT_N` default-valued
 * entities in each, every one at `GENERATION`, and no other entity.
 *
 * Takes no entity count, for the same reason `benchCreateWorld` takes none: a frame benchmark and
 * its inlined twin must measure the same world.
 *
 * @returns The world and its nine storages; the caller owns the world and nothing here releases
 * it.
 */
export function makeFrameWorld(): FrameCtx {
  const world = createWorld();
  ageSlots(register(world, trackedArch), FRAME_STORAGES * DEFAULT_N);
  return {
    world,
    tracked: registerDefaults(world, trackedArch),
    bg: registerDefaults(world, bgArch),
    spawn: registerDefaults(world, spawnArch),
    tag: registerDefaults(world, tagArch),
    chain: registerDefaults(world, chainArch),
    soa1: registerDefaults(world, soa1Arch),
    soa2: registerDefaults(world, soa2Arch),
    soa5: registerDefaults(world, soa5Arch),
    soa10: registerDefaults(world, soa10Arch),
  };
}

/**
 * Register `arch` in `world` and fill its storage with `DEFAULT_N` default-valued entities.
 *
 * @param world - World to register the archetype in.
 * @param arch - Archetype to register and spawn from; it must declare no required relation,
 * since every entity is spawned with no overrides.
 * @returns The registered storage, holding `DEFAULT_N` entities.
 */
function registerDefaults<A extends AnyArchetype>(world: World, arch: A): Storage<A> {
  const storage = register(world, arch);
  // Widened to bare Storage: the generic A is unresolved here, so the
  // no-overrides spawn form (rejected for required-relation archetypes)
  // cannot be proven applicable; bench archetypes carry no relations.
  const untyped: Storage = storage;
  spawnMany(untyped, DEFAULT_N);
  return storage;
}

// ---------------------------------------------------------------------------
// Benchmark descriptions
// ---------------------------------------------------------------------------

/**
 * Release a benchmark context by destroying its world.
 *
 * @param ctx - The context to release; its world is unusable afterwards.
 */
function destroyCtxWorld(ctx: { world: World }): void {
  destroyWorld(ctx.world);
}

/**
 * Describe a benchmark whose body leaves its world as it found it: one build, then every warmup
 * and timed call over the same context.
 *
 * Benchmarks that must match, such as an `each()` benchmark and its inlined twin, pass the same
 * `build`, so they can differ only in the body they time.
 *
 * @param build - Builds the context the body runs over; repset calls it once per process, outside
 * the clock.
 * @param body - The pass to time; every call repset times receives the same context, so it must
 * leave that context as it found it.
 * @returns A repset benchmark with `build` as its shared setup and `body` as its function, whose
 * teardown destroys the context's world after the last timed call; nothing runs until it is
 * measured.
 */
export function warmedBench<C extends { world: World }>(
  build: () => C,
  body: (ctx: C) => void,
): Benchmark<C> {
  return { setup: build, fn: body, teardown: destroyCtxWorld };
}

/**
 * Describe a benchmark whose body uses up the world it runs against, so every timed call gets a
 * freshly built one. Most such bodies change the population, by spawning or despawning. A body can
 * also use up a world whose population it leaves alone, when it times work a world does only once
 * for the same input: `query/cache_cold` times a target's first resolution in a world, and a second
 * call that passed the same target object would find the cached one.
 *
 * @param build - Produces a fresh context; repset calls it before every timed call, outside the
 * clock.
 * @param body - Work to time, run exactly once on each context; it may consume the world freely.
 * @returns A repset benchmark that runs `build` before every call of `body`, whose teardown
 * destroys each context's world after its call; nothing runs until it is measured.
 */
export function manualBench<C extends { world: World }>(
  build: () => C,
  body: (ctx: C) => void,
): Benchmark<C> {
  return { setup: build, fn: body, teardown: destroyCtxWorld, setupPerCall: true };
}
