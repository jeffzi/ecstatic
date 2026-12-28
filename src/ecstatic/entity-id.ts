/**
 * Entity ID encoding (gen-high layout):
 * ```
 * id    = gen * MAX_INDEX + index
 * index = id & INDEX_MASK        (low bits)
 * gen   = floor(id / MAX_INDEX)  (cold path only: debug, display)
 * ```
 *
 * Every id stays below 2^30, the small-integer range of every V8 build, so an id is never boxed
 * as a heap number.
 *
 * Worlds store the full packed ID of each entity in a generation table.
 * Staleness check: `generations[index] === id` (no gen extraction needed).
 * Gen advance on despawn: `generations[index]` becomes the slot's next id negated, so that no id
 * matches a free slot; spawn negates it back. The next id is `id + MAX_INDEX`, or
 * `MAX_INDEX + index` again after the last generation.
 * Fresh slot init: `generations[index] = MAX_INDEX + index` (gen=1, skips 0 sentinel).
 * Slot 0 before its first spawn: {@link NEVER_SPAWNED}.
 */

import type { ArchetypeDescriptor } from "./archetype.js";
import type { ComponentDescriptor, ComponentName } from "./component.js";

/**
 * Names of every component — required and optional — on the archetype
 * parameter. Accepts an `ArchetypeDescriptor` (storage-typed ids) or a bare
 * component tuple (query-view ids). An unresolvable parameter yields `never`
 * and an untyped descriptor yields a `string` index signature — either way the
 * resulting id satisfies only `With<[]>`, never a named constraint.
 */
type PresenceKeys<Arch> =
  Arch extends ArchetypeDescriptor<infer C, infer O>
    ? ComponentName<C[number] | O[number]>
    : Arch extends readonly ComponentDescriptor[]
      ? ComponentName<Arch[number]>
      : never;

/** Compile-time component presence map derived from the archetype parameter. */
type ComponentPresenceMap<Arch> = { [K in PresenceKeys<Arch>]: true };

/**
 * Brand type to distinguish EntityId from raw numbers at the type level.
 *
 * The archetype parameter carries a component presence map so relation write
 * sites can shape-check targets via {@link With}; it is erased at runtime and
 * defaults to `unknown` (empty presence map), so `EntityId<A>` is assignable
 * to plain `EntityId` everywhere.
 */
export type EntityId<_Arch = unknown> = number & {
  readonly __brand: "EntityId";
  readonly __ecstatic_entity_meta: {
    components: ComponentPresenceMap<_Arch>;
    archetype: _Arch;
  };
};

/**
 * Cross-archetype constraint: accepts any `EntityId` whose archetype includes
 * the given component(s) — a single component, or a readonly tuple where
 * `With<[]>` admits every `EntityId`.
 */
export type With<C extends ComponentDescriptor | readonly ComponentDescriptor[]> = EntityId & {
  readonly __ecstatic_entity_meta: {
    components: {
      [K in C extends readonly ComponentDescriptor[] ? C[number] : C as ComponentName<K>]: true;
    };
  };
};

/** Number of bits used for the entity index (low bits). */
const INDEX_BITS = 20;

/** Maximum entity index (exclusive) per world. Also the gen stride. */
export const MAX_INDEX = 2 ** INDEX_BITS;

/**
 * Maximum generation value (exclusive).
 *
 * Index and generation bits together total 30, which keeps every id below 2^30 — the
 * small-integer range of every V8 build.
 */
export const MAX_GEN = 2 ** (30 - INDEX_BITS);

/**
 * Ids stay below 2^30, inside the 32-bit range the bitwise AND operates on, so the mask never
 * truncates an id.
 */
const INDEX_MASK = MAX_INDEX - 1;

/** Error message thrown when a spawn would need an entity index of `MAX_INDEX` or more. */
export const OVERFLOW_MSG = `entity index overflow (max ${MAX_INDEX - 1} per world)`;

/** Sentinel for `freeHead`/freelist links meaning "no free slot". */
export const NO_FREE_SLOT = -1;

/**
 * Generation-table entry of slot 0 before its first spawn. A zero-filled entry would equal the
 * id 0, whose index is 0, and report it alive. Every other slot may stay zero: an id with a
 * nonzero index is never 0.
 */
export const NEVER_SPAWNED = -1;

/**
 * Assert that an entity index is within valid bounds.
 *
 * @param index - Candidate index for a never-used slot, i.e. the world's `nextIndex` before it is
 *   claimed; recycled freelist indices were checked when first issued and need no re-check.
 *
 * @throws If `index >= MAX_INDEX`, with {@link OVERFLOW_MSG}; nothing has been mutated yet, so the
 *   world stays consistent after the throw
 */
export function assertEntityIndex(index: number): void {
  if (index >= MAX_INDEX) {
    throw new Error(OVERFLOW_MSG);
  }
}

/**
 * Hot-path extraction used throughout storage indexing.
 *
 * A mask rather than `id % MAX_INDEX`: ids are read from float-typed tables, and a float modulo
 * costs more the more bits are set in the id's generation, while the mask is constant time.
 *
 * @param id - Packed entity id; typed as a raw number so an occupied slot's generation-table entry
 *   can be passed without a brand. A free slot's entry is negative: negate it first.
 * @returns The slot index in `[0, MAX_INDEX)`, independent of the id's generation.
 */
export function entityIndex(id: number): number {
  return id & INDEX_MASK;
}

/**
 * Pack a fresh entity ID for a new index slot (gen=1, skipping gen=0 sentinel).
 *
 * Used when a fresh (never-used) index slot is initialized. A reused slot reads its
 * pre-computed ID, stored negated, from its generation table entry; when the slot's
 * generation counter wraps at `MAX_GEN`, despawn stores this same value there, negated,
 * without calling this function.
 *
 * @param index - Slot index in `[0, MAX_INDEX)`; not range-checked here, `assertEntityIndex` runs
 *   before a fresh slot is claimed.
 * @returns The packed id `MAX_INDEX + index`, i.e. generation 1 for that slot.
 */
export function initialEntityId(index: number): EntityId {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- branded type boundary
  return (MAX_INDEX + index) as EntityId;
}

/**
 * Extract the generation counter from a packed ID (cold path: debug/display only).
 * Hot paths use full-ID comparison (`generations[index] === id`) instead.
 *
 * @param id - Packed entity id; typed as a raw number so an occupied slot's generation-table entry
 *   can be passed without a brand. A free slot's entry is negative: negate it first.
 * @returns The generation in `[0, MAX_GEN)`; issued ids start at 1, so 0 identifies the
 *   "no entity" sentinel.
 */
export function entityGen(id: number): number {
  return Math.floor(id / MAX_INDEX);
}
