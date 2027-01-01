/**
 * Queries across archetypes: `query` over every matching row, and the reverse queries over the
 * sources linked to a target.
 *
 * `query` iterates matching rows across every registered archetype that carries the filter's `all`
 * components (as required columns or enabled optionals, per filter semantics).
 *
 * Resolution — which storages match and with which matcher — is cached per
 * (filter object, world) pair: a module-level WeakMap keyed by the filter's
 * identity holds one entry per world, validated against the world's
 * `queryEpoch` (bumped by `register`/`destroyWorld`). Matched-row flags live
 * on the matchers and update in place as entities change, so a cached
 * resolution stays correct until the archetype set itself changes. Hoist the
 * filter object to benefit from the cache; a fresh literal per call
 * re-resolves every time.
 *
 * Reverse queries: iterate, list, probe, or count the source entities linked
 * to a target through a relation, walking the world's reverse map instead of
 * scanning storages.
 *
 * A stale target ID (one whose generation has advanced) visits nothing,
 * matching `getTarget`: the check compares generations, so a dead ID matches
 * again only once its slot has been despawned 1,023 times since the ID was
 * issued, the ID's own despawn included, and then taken by a new entity. An
 * unregistered relation (no reverse-map entry) also visits nothing.
 *
 * `hasSources` and `countSources` only probe the bucket and allocate nothing.
 * `querySources` and `getSources` walk it, and the engine allocates one `Map`
 * entry pair per source, budgeted in `benchmarks/alloc/gate.ts`.
 * `querySources` binds the same pooled per-storage views as `query`, released
 * in a `finally` so a throwing callback unwinds cleanly; its filtered
 * overloads also pay `normalizeFilter`'s one axes tuple per storage
 * resolution. `getSources` without `out` returns a fresh array.
 */

import type { ComponentDescriptor, ComponentName } from "./component.js";
import type { EntityId } from "./entity-id.js";
import { entityIndex } from "./entity-id.js";
import type { BoundView, EachView, ViewSlotValue } from "./entity/each.js";
import { acquireView, eachStorageMatched, releaseView } from "./entity/each.js";
import type { SourceBucket } from "./entity/reverse-map.js";
import { soleStorage, sourceBucket } from "./entity/reverse-map.js";
import type { EachFilter } from "./filter.js";
import { normalizeFilter, resolveFilter, resolveFilterMasks } from "./filter.js";
import type { Matcher } from "./matcher.js";
import type { Relation } from "./relation.js";
import type { Storage, World, WorldState } from "./world.js";

/** Thrown by query when the all axis (or comps array) is empty. */
export const ERROR_QUERY_EMPTY = "query requires at least one component";

/**
 * Synthetic view type for query callbacks: required slots from the `all`
 * axis (tags as literal `true`), optional truthiness-narrowed slots from the
 * `any` axis; `none` components never appear. Slots are read-only, the fields
 * of a data component inside them are not.
 */
export type QueryView<All extends ComponentDescriptor, Any extends ComponentDescriptor = never> = {
  /** Branded with the all-axis components: present on every visited entity. */
  readonly id: EntityId<readonly All[]>;
} & { readonly [P in All as ComponentName<P>]: ViewSlotValue<P> } & {
  readonly [P in Any as ComponentName<P>]: ViewSlotValue<P> | undefined;
};

/** Per-world resolution of one filter object, valid while the epoch matches. */
interface ResolvedQuery {
  readonly epoch: number;
  readonly storages: readonly Storage[];
  readonly matchers: readonly Matcher[];
}

/**
 * What a query selects: a component array (`{all}` shorthand) or a filter object.
 *
 * Structurally widened from QueryFilter so the spread tuples of `query`'s generic overloads stay
 * provably assignable; the overloads enforce non-emptiness.
 */
type QueryTarget =
  | readonly ComponentDescriptor[]
  | {
      readonly all: readonly ComponentDescriptor[];
      readonly any?: readonly ComponentDescriptor[];
      readonly none?: readonly ComponentDescriptor[];
    };

/** Filter-object identity → per-world cached resolutions. */
const QUERY_CACHE = new WeakMap<object, WeakMap<WorldState, ResolvedQuery>>();

/**
 * Test whether a storage's archetype carries every listed component, required or optional.
 *
 * @param storage - Storage whose archetype is tested; only its component set is read.
 * @param compIds - Components to look for; an empty list matches every storage.
 * @returns `true` when every listed component is on the archetype, `false` at the first missing one.
 */
function storageHasAll(storage: Storage, compIds: readonly ComponentDescriptor[]): boolean {
  for (const comp of compIds) {
    if (!storage.componentLookup.has(comp)) {
      return false;
    }
  }
  return true;
}

/**
 * Collect the storages in a world whose archetypes carry all listed components.
 *
 * @param world - World whose registered storages are scanned, in registration order.
 * @param compIds - Components every returned storage must carry; an empty list matches every
 *   storage.
 * @returns A fresh array per call, in registration order; empty when nothing matches.
 */
export function findArchetypes(
  world: WorldState,
  compIds: readonly ComponentDescriptor[],
): Storage[] {
  const archetypes: Storage[] = [];
  for (const storage of world.storages.values()) {
    if (storageHasAll(storage, compIds)) {
      archetypes.push(storage);
    }
  }
  return archetypes;
}

/**
 * Resolve (or reuse) the storages a query visits and the matcher each one is filtered with.
 *
 * Part of the runtime contract with the optimizer: generated code calls this in place of
 * {@link query} and runs its own row loops, so it relies on the pairing by index, on the visiting
 * order, on empty storages being included, and on the identity cache, all as `@returns` states them.
 *
 * @param world - World whose registered storages are searched; `register` and `destroyWorld`
 *   invalidate its cached resolutions.
 * @param target - Component array, treated as the `all` axis, or `{all, any?, none?}`. Its identity
 *   is the cache key, so a fresh literal per call never hits the cache.
 * @returns The resolution, with `storages[i]` paired to `matchers[i]`, in the order `query` visits
 *   the storages (registration order). Empty storages are included, since they can fill up while
 *   the resolution is cached; storages that can never match are left out. The same object is
 *   returned for the same `target` and `world` until the world's storages change, so callers must
 *   not mutate it.
 * @throws If the `all` axis (or component array) is empty
 */
export function resolveQueryTarget(world: World, target: QueryTarget): ResolvedQuery {
  const state: WorldState = world;

  let perWorld = QUERY_CACHE.get(target);
  const cached = perWorld?.get(state);
  if (cached !== undefined && cached.epoch === state.queryEpoch) {
    return cached;
  }

  const [allIds, anyIds, noneIds] = normalizeFilter(target);
  if (allIds.length === 0) {
    throw new Error(ERROR_QUERY_EMPTY);
  }

  const storages: Storage[] = [];
  const matchers: Matcher[] = [];
  for (const storage of findArchetypes(state, allIds)) {
    const matcher = resolveFilterMasks(storage, allIds, anyIds, noneIds);
    if (matcher === false) {
      continue;
    }
    storages.push(storage);
    matchers.push(matcher);
  }

  const resolved: ResolvedQuery = { epoch: state.queryEpoch, storages, matchers };
  if (perWorld === undefined) {
    perWorld = new WeakMap();
    QUERY_CACHE.set(target, perWorld);
  }
  perWorld.set(state, resolved);
  return resolved;
}

/**
 * Iterate matching rows across every registered archetype that carries all
 * listed components. The comps-array form is `{all}` shorthand; the filter
 * form takes `{all, any?, none?}` where `all` is required and non-empty
 * (unlike `each`, whose axes are all optional). Archetypes that can never
 * match and empty storages are skipped; iteration within each storage is
 * reverse, so despawning the current entity is safe.
 *
 * @param world - World whose registered archetypes are searched; `register`
 *   and `destroyWorld` invalidate the cached resolution.
 * @param comps - Non-empty component list, treated as the `all` axis; hoist it
 *   to a constant so the per-world resolution cache keys on the same object
 *   every call.
 * @param filter - Alternative to `comps`: `{all, any?, none?}` where `all` is
 *   a non-empty list; hoist it to a constant for the same cache-identity
 *   reason as `comps`.
 * @param fn - Called once per matching entity with the storage's pooled view
 *   rebound in place; the same object is reused across calls, so keep the
 *   `id` rather than the view for anything outliving the callback.
 * @throws If the `all` axis (or comps array) is empty
 * @throws If `fn` is not a function (reachable only past the overload types)
 * @throws Whatever `fn` throws, after the pooled view has been released
 */
export function query<const Comps extends readonly [ComponentDescriptor, ...ComponentDescriptor[]]>(
  world: World,
  comps: readonly [...Comps],
  fn: (view: QueryView<Comps[number]>) => void,
): void;
export function query<
  const All extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
  const Any extends readonly ComponentDescriptor[] = readonly [],
>(
  world: World,
  filter: {
    readonly all: readonly [...All];
    readonly any?: readonly [...Any];
    readonly none?: readonly ComponentDescriptor[];
    readonly __ecstatic_name?: never;
  },
  fn: (view: QueryView<All[number], Any[number]>) => void,
): void;
export function query(world: World, target: QueryTarget, fn: unknown): void {
  if (typeof fn !== "function") {
    throw new Error("invalid query callback");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the overloads type fn as a view callback; runtime views are EachView objects
  const callback = fn as (view: EachView) => void;

  const { storages, matchers } = resolveQueryTarget(world, target);
  for (let i = 0; i < storages.length; i++) {
    const storage = storages[i];
    /* istanbul ignore next */
    if (storage === undefined) throw new Error("invariant: storage index out of bounds");
    if (storage.n > 0) {
      const matcher = matchers[i];
      /* istanbul ignore next */
      if (matcher === undefined) throw new Error("invariant: matcher index out of bounds");
      eachStorageMatched(storage, matcher, callback);
    }
  }
}

function releaseIfAcquired(storage: Storage | undefined): void {
  if (storage !== undefined) releaseView(storage);
}

/**
 * Resolve the live source bucket for a (relation, target) pair.
 *
 * @param world - World whose `generation` table validates the target and whose `reverseMap`
 *   holds the relation's buckets.
 * @param rel - Relation descriptor keying the reverse map.
 * @param target - Packed entity id of the link target; its generation is checked, not just its
 *   index, so a dead id matches again only once its slot has been despawned 1,023 times since
 *   the id was issued, the id's own despawn included, and then taken by a new entity.
 * @returns The bucket mapping source index to source storage — the world's own live `Map`, not a
 *   copy — or `undefined` when the target is stale, the relation is unregistered, or no source
 *   was ever linked to the target (buckets persist once created, so one may be empty).
 */
function resolveBucket(
  world: World,
  rel: ComponentDescriptor,
  target: EntityId,
): SourceBucket | undefined {
  const targetIndex = entityIndex(target);
  // Stale target → no sources (no error, matches getTarget behavior)
  if (world.generation[targetIndex] !== target) {
    return undefined;
  }
  const relMap = world.reverseMap.get(rel);
  if (relMap === undefined) {
    return undefined;
  }
  return sourceBucket(relMap, targetIndex);
}

/**
 * Iterate all source entities that link to a given target via a relation.
 *
 * Visits every source seeded by birth-link (`spawn`/`spawnMany`) or `link`,
 * across all source archetypes, binding each source through the pooled
 * per-storage view (the same view shape as `query`). Iteration order is the
 * bucket's insertion order; despawning the current source inside the
 * callback is safe. A source newly linked to the target mid-pass IS visited
 * in the same pass (JS Map iteration sees entries inserted during the walk
 * — unlike `each`, whose backward row scan skips mid-pass spawns). Re-linking
 * a source to the target it already has keeps its place in the order, so it
 * is not visited again.
 *
 * With a filter (`{all?, any?, none?}` or the component-array `{all}`
 * shorthand), resolution is per storage: a storage that can never match is
 * skipped without touching its sources, and per-source enabled-bit semantics
 * match `each` filters.
 *
 * @param world - World whose reverse map is walked.
 * @param rel - Relation the sources link through.
 * @param target - Packed entity id of the link target; a stale id (generation advanced) visits
 *   nothing rather than throwing.
 * @param filter - Optional. Component-array `{all}` shorthand or `{all?, any?, none?}` descriptor,
 *   resolved per storage; when given, `fn` is the following argument and sees only matching
 *   sources.
 * @param fn - Called once per source with the pooled per-storage view, rebound to each row; the
 *   view object is reused across calls, so it is valid only for the duration of the callback.
 * @throws If the callback argument is not a function (reachable only from untyped callers), even
 *   when the target is stale or has no sources.
 * @throws Whatever `fn` throws, after the pooled view has been released.
 * @throws If the reverse map lists a source that has no row, or a view is not set up (invariant
 *   guards, unreachable).
 */
/* oxlint-disable max-params -- public API: querySources overloads */
export function querySources<R extends Relation>(
  world: World,
  rel: R,
  target: EntityId,
  fn: (view: QueryView<R>) => void,
): void;
export function querySources<
  R extends Relation,
  const Comps extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
>(
  world: World,
  rel: R,
  target: EntityId,
  filter: readonly [...Comps],
  fn: (view: QueryView<R | Comps[number]>) => void,
): void;
export function querySources<
  R extends Relation,
  const Any extends readonly ComponentDescriptor[] = readonly [],
>(
  world: World,
  rel: R,
  target: EntityId,
  filter: {
    readonly all?: readonly [];
    readonly any?: readonly [...Any];
    readonly none?: readonly ComponentDescriptor[];
    readonly __ecstatic_name?: never;
  },
  fn: (view: QueryView<R, Any[number]>) => void,
): void;
export function querySources<
  R extends Relation,
  const All extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
  const Any extends readonly ComponentDescriptor[] = readonly [],
>(
  world: World,
  rel: R,
  target: EntityId,
  filter: {
    readonly all: readonly [...All];
    readonly any?: readonly [...Any];
    readonly none?: readonly ComponentDescriptor[];
    readonly __ecstatic_name?: never;
  },
  fn: (view: QueryView<R | All[number], Any[number]>) => void,
): void;
export function querySources(
  world: World,
  rel: ComponentDescriptor,
  target: EntityId,
  filterOrFn: unknown,
  maybeFn?: unknown,
): void {
  /* oxlint-enable max-params */
  const fn = maybeFn === undefined ? filterOrFn : maybeFn;
  if (typeof fn !== "function") {
    throw new Error("invalid querySources callback");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the overloads type fn as a view callback; runtime views are EachView objects
  const callback = fn as (view: EachView) => void;

  const bucket = resolveBucket(world, rel, target);
  if (bucket === undefined) {
    return;
  }

  if (maybeFn === undefined) {
    querySourcesUnfiltered(bucket, callback);
    return;
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filtered overloads type this argument
  const filter = filterOrFn as readonly ComponentDescriptor[] | EachFilter;
  const relMap = world.reverseMap.get(rel);
  /* istanbul ignore next */
  if (relMap === undefined) throw new Error("invariant: relation not in reverse map");
  // While a single storage has ever sourced the relation, its matcher and view resolve once and the
  // loop reads them from locals. Otherwise sources interleave across archetypes.
  const sole = soleStorage(relMap);
  if (sole !== false && sole !== undefined) {
    querySourcesFilteredSole(bucket, sole, filter, callback);
  } else {
    querySourcesFilteredMulti(bucket.entries(), undefined, filter, callback);
  }
}

function querySourcesUnfiltered(bucket: SourceBucket, callback: (view: EachView) => void): void {
  // The flat bucket interleaves sources from different archetypes in
  // insertion order, so the bound view is cached behind a storage-identity
  // compare — re-acquired only when the entry's storage changes.
  let acquired: Storage | undefined;
  let bound: BoundView | undefined;
  try {
    for (const [sourceIndex, storage] of bucket) {
      if (storage !== acquired) {
        releaseIfAcquired(acquired);
        acquired = storage;
        bound = acquireView(storage);
      }
      /* istanbul ignore next */
      if (bound === undefined) throw new Error("invariant: bound view unset after acquire");
      const di = storage.sparse[sourceIndex];
      /* istanbul ignore next */
      if (di === undefined) throw new Error("invariant: source missing from sparse array");
      bound.bind(di);
      callback(bound.view);
    }
  } finally {
    releaseIfAcquired(acquired);
  }
}

function querySourcesFilteredSole(
  bucket: SourceBucket,
  sole: Storage,
  filter: readonly ComponentDescriptor[] | EachFilter,
  callback: (view: EachView) => void,
): void {
  const matcher = resolveFilter(sole, filter);
  if (matcher === false) {
    return;
  }
  const skipMatchCheck = matcher.filterMask === 0;
  const entries = bucket.entries();
  // The single-storage flag was read before the walk, so a source from
  // another archetype can still join the bucket mid-callback (inserting it
  // degrades the flag, but this walk already captured it). Rows
  // belong to `sole` only while their storage compares equal; the first
  // foreign entry hands the rest of the walk to the multi-storage loop, which
  // re-resolves the matcher and view per storage.
  let foreign: [number, Storage] | undefined;
  const bound = acquireView(sole);
  try {
    for (;;) {
      const next = entries.next();
      if (next.done === true) {
        break;
      }
      const [sourceIndex, storage] = next.value;
      if (storage !== sole) {
        foreign = next.value;
        break;
      }
      // Read sparse and matched through their owners each row: growth inside
      // the callback replaces both arrays (the each() invariant).
      const di = sole.sparse[sourceIndex];
      /* istanbul ignore next */
      if (di === undefined) throw new Error("invariant: source missing from sparse array");
      if (skipMatchCheck || matcher.matched[di] !== 0) {
        bound.bind(di);
        callback(bound.view);
      }
    }
  } finally {
    releaseView(sole);
  }
  if (foreign !== undefined) {
    querySourcesFilteredMulti(entries, foreign, filter, callback);
  }
}

/** The storage a multi-storage filtered walk is in, refreshed when the entry's storage changes. */
interface MultiStorageState {
  /**
   * The storage's matcher, or `undefined` when no row of the storage can match. Its `matched` array
   * is read through it per row because growth inside the callback replaces the array.
   */
  matcher: Matcher | undefined;
  /** The storage whose pooled view is currently checked out, if any. */
  acquired: Storage | undefined;
  bound: BoundView | undefined;
}

/**
 * Re-resolve the matcher and swap the checked-out view for a new storage.
 *
 * @param state - Walk state mutated in place: `matcher` is cleared when the storage can never match
 *   (and nothing else changes), otherwise `matcher`, `acquired`, and `bound` are refreshed and the
 *   previously acquired view is released.
 * @param storage - The storage the next bucket entries belong to.
 * @param filter - Component-array shorthand or `{all?, any?, none?}` descriptor resolved against
 *   `storage`.
 */
function enterStorage(
  state: MultiStorageState,
  storage: Storage,
  filter: readonly ComponentDescriptor[] | EachFilter,
): void {
  const matcher = resolveFilter(storage, filter);
  if (matcher === false) {
    state.matcher = undefined;
    return;
  }
  state.matcher = matcher;
  releaseIfAcquired(state.acquired);
  state.acquired = storage;
  state.bound = acquireView(storage);
}

function pullNext<T>(iter: IterableIterator<T>): T | undefined {
  const next = iter.next();
  return next.done === true ? undefined : next.value;
}

/**
 * Walk bucket entries with per-storage state, refreshed only when the entry's storage changes
 * (storage-identity compare) — the flat bucket interleaves sources from different archetypes in
 * insertion order.
 *
 * @param entries - Bucket iterator, possibly already advanced by the sole-storage walk; consumed
 *   to exhaustion.
 * @param pending - An entry already pulled from `entries`: the sole walk pulls one to detect a
 *   foreign storage and hands the remainder of the walk over here, so that entry is processed
 *   before the iterator advances again. `undefined` when the walk starts from the iterator.
 * @param filter - Component-array shorthand or `{all?, any?, none?}` descriptor, re-resolved on
 *   each storage change.
 * @param callback - Invoked with the pooled view bound to each matching source row; the view of
 *   the last storage entered is released in a `finally`, even when the callback throws.
 */
function querySourcesFilteredMulti(
  entries: MapIterator<[number, Storage]>,
  pending: [number, Storage] | undefined,
  filter: readonly ComponentDescriptor[] | EachFilter,
  callback: (view: EachView) => void,
): void {
  let pendingEntry = pending;
  let lastStorage: Storage | undefined;
  const state: MultiStorageState = {
    matcher: undefined,
    acquired: undefined,
    bound: undefined,
  };
  try {
    for (;;) {
      const entry = pendingEntry ?? pullNext(entries);
      pendingEntry = undefined;
      if (entry === undefined) break;
      const [sourceIndex, storage] = entry;
      if (storage !== lastStorage) {
        lastStorage = storage;
        enterStorage(state, storage, filter);
      }
      const { matcher, bound } = state;
      if (matcher === undefined) {
        continue;
      }
      const di = storage.sparse[sourceIndex];
      /* istanbul ignore next */
      if (di === undefined) throw new Error("invariant: source missing from sparse array");
      /* istanbul ignore next */
      if (bound === undefined) throw new Error("invariant: bound view unset after acquire");
      if (matcher.filterMask === 0 || matcher.matched[di] !== 0) {
        bound.bind(di);
        callback(bound.view);
      }
    }
  } finally {
    releaseIfAcquired(state.acquired);
  }
}

/**
 * Return all source entity IDs linked to a given target via a relation — the non-callback
 * complement to `querySources` (same visit set, no filtering).
 *
 * @param world - World whose reverse map is read.
 * @param rel - Relation the sources link through.
 * @param target - Packed entity id of the link target.
 * @param out - Optional buffer to reuse: ids are written from index 0 and its length is set to
 *   the source count, truncating any longer tail; a stale target, an unregistered relation, or a
 *   target with no sources empties it. Omit to allocate a fresh array.
 * @returns The ids in bucket insertion order — `out` itself when given, else a new array — so
 *   `result.length` is the source count on every call.
 * @throws If the reverse map lists a source that has no row (invariant guards, unreachable).
 */
export function getSources(
  world: World,
  rel: Relation,
  target: EntityId,
  out?: EntityId[],
): EntityId[] {
  const result: number[] = out ?? [];
  let count = 0;

  const bucket = resolveBucket(world, rel, target);
  if (bucket !== undefined) {
    for (const [sourceIndex, storage] of bucket) {
      const di = storage.sparse[sourceIndex];
      /* istanbul ignore next */
      if (di === undefined) throw new Error("invariant: source missing from sparse array");
      const entityId = storage.entities[di];
      /* istanbul ignore next */
      if (entityId === undefined) throw new Error("invariant: entity missing from dense array");
      result[count] = entityId;
      count++;
    }
  }

  // Truncate the reused tail (no-op for a fresh array)
  result.length = count;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- branded type boundary: the entities column stores packed entity IDs
  return result as EntityId[];
}

/**
 * Whether at least one source is linked to the target via the relation. Zero allocation: only
 * the bucket's size is probed.
 *
 * @param world - World whose reverse map is read.
 * @param rel - Relation the sources link through.
 * @param target - Packed entity id of the link target.
 * @returns `true` when the target's bucket holds a source; `false` for a stale target, an
 *   unregistered relation, or a target with no sources.
 */
export function hasSources(world: World, rel: Relation, target: EntityId): boolean {
  const bucket = resolveBucket(world, rel, target);
  return bucket !== undefined && bucket.size !== 0;
}

/**
 * Number of source entities linked to the target via the relation, across all archetypes. Zero
 * allocation: only the bucket's size is read.
 *
 * @param world - World whose reverse map is read.
 * @param rel - Relation the sources link through.
 * @param target - Packed entity id of the link target.
 * @returns The bucket size, or `0` for a stale target, an unregistered relation, or a target with
 *   no sources.
 */
export function countSources(world: World, rel: Relation, target: EntityId): number {
  const bucket = resolveBucket(world, rel, target);
  return bucket === undefined ? 0 : bucket.size;
}
