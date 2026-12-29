/**
 * Cross-archetype query: iterate matching rows across every registered
 * archetype that carries the filter's `all` components (as required columns
 * or enabled optionals, per filter semantics).
 *
 * Resolution — which storages match and with which matcher — is cached per
 * (filter object, world) pair: a module-level WeakMap keyed by the filter's
 * identity holds one entry per world, validated against the world's
 * `queryEpoch` (bumped by `register`/`destroyWorld`). Matched-row flags live
 * on the matchers and update in place as entities change, so a cached
 * resolution stays correct until the archetype set itself changes. Hoist the
 * filter object to benefit from the cache; a fresh literal per call
 * re-resolves every time.
 */

import type { ComponentDescriptor, ComponentName } from "./component.js";
import type { EntityId } from "./entity-id.js";
import type { EachView, ViewSlotValue } from "./entity/each.js";
import { eachStorageMatched } from "./entity/each.js";
import { ERROR_QUERY_EMPTY } from "./errors.js";
import { findArchetypes, normalizeFilter, resolveFilterMasks } from "./filter.js";
import type { Matcher } from "./matcher.js";
import type { Storage, World, WorldState } from "./world.js";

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
