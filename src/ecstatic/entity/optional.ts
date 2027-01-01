/**
 * Optional-component toggles: flip per-row presence bits on and off.
 *
 * `enable` sets a component's mask bit and optionally patches its SoA fields;
 * `disable` clears the bit and touches no data, so a later `enable` with no
 * values resumes the retained slot values. Both take a component, a component
 * array (`disable`), or a record (`enable`), and dispatch by id from a world
 * handle when given one.
 */

import type { ComponentDescriptor, ComponentFields } from "../component.js";
import { isComponentDescriptor } from "../component.js";
import { DEBUG } from "../debug.js";
import type { EntityId } from "../entity-id.js";
import { entityIndex } from "../entity-id.js";
import { applyMaskAnd, applyMaskOr, refreshMatchersAll, refreshMatchersRows } from "../matcher.js";
import { getRelationMeta } from "../relation.js";
import type { FieldColumn, Storage, World } from "../world.js";
import {
  heldTop,
  holdFieldValues,
  releaseHeld,
  writeHeldFields,
  writeHeldFieldsAt,
} from "./held.js";
import type {
  AllNames,
  ArchetypeOfStorage,
  CheckOptional,
  CheckOptionalList,
  OptionalNames,
  OptionalOverridesFor,
} from "./optional-types.js";
import { alive, ERROR_STALE_ENTITY_ID, resolveEntityArch, validateEntity } from "./resolve.js";

/** Thrown by the array form of disable when given an empty component list. */
export const ERROR_DISABLE_EMPTY = "disable requires at least one component";

/** Thrown by disableMany when given an empty component list. */
export const ERROR_DISABLE_MANY_EMPTY = "disableMany requires at least one component";

/**
 * Message for toggling or checking a component the archetype doesn't declare optional.
 *
 * @param name - Declared component name; for the record form of enable/disable it is the key the
 *   caller wrote.
 * @returns Message text naming the component; the caller wraps it in `new Error`, this never throws.
 */
export function errorNotOptional(name: string): string {
  return `component ${name} is not optional on this archetype`;
}

/**
 * Message for a record-form key that names no component on the archetype.
 *
 * @param name - The key as the caller wrote it, which matched no component on the storage's archetype.
 * @returns Message text echoing the key so typos are visible; the caller wraps it in `new Error`.
 */
function errorUnknownComponent(name: string): string {
  return `unknown component name: ${name}`;
}

/**
 * Message for enable/disable given a relation — link/unlink own relation toggles.
 *
 * @param name - Declared name of the relation that was passed to enable or disable.
 * @param targetOp - Relation operation the message points the caller at: `"link"` from enable
 *   paths, `"unlink"` from disable paths.
 * @returns Message text naming both the relation and the operation to use instead; the caller
 *   wraps it in `new Error`.
 */
function errorRelationToggle(name: string, targetOp: "link" | "unlink"): string {
  return `${name} is a relation — use ${targetOp}() instead`;
}

// ---------------------------------------------------------------------------
// Toggle primitives
// ---------------------------------------------------------------------------

/**
 * Reject relation components in enable/disable operations — link/unlink own them.
 *
 * @param comp - Component about to be toggled; a non-relation component passes through untouched.
 * @param targetOp - The relation operation the error message points the caller to instead.
 * @throws If `comp` is a relation component
 */
function rejectRelation(comp: ComponentDescriptor, targetOp: "link" | "unlink"): void {
  const rel = getRelationMeta(comp);
  if (rel !== undefined) {
    throw new Error(errorRelationToggle(rel.__ecstatic_name, targetOp));
  }
}

/**
 * Look up an optional component's presence bit.
 *
 * @param storage - Storage whose archetype declares the optionals.
 * @param comp - Component to look up.
 * @returns The component's presence bit.
 * @throws If `comp` is not optional on the archetype
 */
function optionalBit(storage: Storage, comp: ComponentDescriptor): number {
  const bit = storage.optionalBitLookup.get(comp);
  if (bit === undefined) {
    throw new Error(errorNotOptional(comp.__ecstatic_name));
  }
  return bit;
}

/**
 * Enable one optional component on a single dense row.
 *
 * @param storage - Storage owning the row; its mask and matcher caches are updated in place.
 * @param di - Dense row to enable on, as resolved before the call.
 * @param comp - Component to enable; must be an optional of the storage's archetype.
 * @param values - Fields to patch, each read once, before the presence bit is set; `undefined`
 *   is a pure bit flip exposing whatever the slot holds. Ignored for tag components, which have
 *   no columns. A getter that moves the entity sends the writes to its new row.
 * @throws If `comp` is not optional on the archetype, before any value is read
 * @throws If DEBUG and a getter on `values` despawned the entity
 * @throws Whatever a getter on `values` throws; the fields before it are already written and the
 *   presence bit is unchanged
 */
export function enableOne(
  storage: Storage,
  di: number,
  comp: ComponentDescriptor,
  values?: Record<string, unknown>,
): void {
  const bit = optionalBit(storage, comp);
  if (values === undefined) {
    applyMaskOr(storage, di, bit);
    return;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-non-null-assertion -- di is a live dense row; entities holds packed ids
  const id = storage.entities[di]! as EntityId;
  writeFieldOverrides(storage, id, comp, values);
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the entity is alive, so its sparse slot is populated
  applyMaskOr(storage, storage.sparse[entityIndex(id)]!, bit);
}

/**
 * Disable one optional component on a single dense row.
 *
 * @param storage - Storage owning the row; its mask and matcher caches are updated in place.
 * @param di - Dense row to disable on.
 * @param comp - Component to disable; must be an optional of the storage's archetype. Its slot
 *   data is left intact, so a later `enableOne` with no values resumes the retained values.
 * @throws If `comp` is not optional on the archetype
 */
export function disableOne(storage: Storage, di: number, comp: ComponentDescriptor): void {
  applyMaskAnd(storage, di, optionalBit(storage, comp));
}

// ---------------------------------------------------------------------------
// Enable resolution
// ---------------------------------------------------------------------------

// Shared scratch and helpers: enable()'s record form and enableMany() both
// resolve overrides through this state before mutating any row.
// BATCH_DENSE_INDICES is also reused by disableMany() via resolveBatchIndices.

// Module-level scratch reused across calls (despawn.ts pattern): the
// resolved override list and the per-id dense indices. The
// resolved list is a stack with `resolvedTop` as its first free entry, so an
// enable run by a getter while a caller's values are read resolves above the
// caller's entries and releases back to them.
const RESOLVED_VALUES: (Record<string, unknown> | undefined)[] = [];
const RESOLVED_COMPS: (ComponentDescriptor | undefined)[] = [];
let resolvedTop = 0;
const BATCH_DENSE_INDICES: number[] = [];

/**
 * Resolve all (name → comp, values) pairs up front so an unknown name or a
 * non-optional component errors before any mutation and before any field
 * value is read. `false` entries are filtered out here so they never enter the
 * per-entity loops.
 *
 * The entries are pushed onto the module scratch stacks, from the
 * `resolvedTop` captured before the call up to the new `resolvedTop`;
 * {@link releaseResolved} drops them, and a throw from here drops the ones
 * already pushed.
 *
 * @param storage - Storage whose archetype resolves each name and whose optional set validates it.
 * @param overrides - Record grammar: a field record or `true` enables the entry, `false` skips it.
 * @returns The combined presence bits of every resolved component.
 * @throws If a key names no component on the archetype
 * @throws If a key names a relation component
 * @throws If a key names a component that is not optional on the archetype
 * @throws Whatever a getter on `overrides` throws
 */
function resolveEnableOverrides(
  storage: Storage,
  overrides: Record<string, Record<string, unknown> | boolean>,
): number {
  const base = resolvedTop;
  let bits = 0;
  try {
    for (const [name, values] of Object.entries(overrides)) {
      if (values === false) {
        continue;
      }
      const comp = storage.componentByName.get(name);
      if (comp === undefined) {
        throw new Error(errorUnknownComponent(name));
      }
      rejectRelation(comp, "link");
      bits |= optionalBit(storage, comp);
      RESOLVED_VALUES[resolvedTop] = typeof values === "boolean" ? undefined : values;
      RESOLVED_COMPS[resolvedTop] = comp;
      resolvedTop += 1;
    }
  } catch (error) {
    releaseResolved(base);
    throw error;
  }
  return bits;
}

/**
 * Write one entity's field values for every resolved entry that carries a values record; see
 * {@link writeFieldOverrides}.
 *
 * @param storage - Storage the entity lives in.
 * @param id - The entity written.
 * @param resolvedBase - First resolved entry of the frame.
 * @throws If DEBUG and a getter despawned the entity
 * @throws Whatever a getter on a values record throws; the fields before it are already written
 */
function writeResolvedValues(storage: Storage, id: EntityId, resolvedBase: number): void {
  for (let k = resolvedBase; k < resolvedTop; k++) {
    const values = RESOLVED_VALUES[k];
    if (values !== undefined) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- every resolved entry has a component
      writeFieldOverrides(storage, id, RESOLVED_COMPS[k]!, values);
    }
  }
}

/**
 * Read the field values of every resolved entry that carries a values record onto the held stack,
 * each declared field once; see {@link holdFieldValues}.
 *
 * @param storage - Storage whose columns the values are held for.
 * @param resolvedBase - First resolved entry of the frame.
 * @throws Whatever a getter on a values record throws; the caller releases its held frame
 */
function holdResolvedValues(storage: Storage, resolvedBase: number): void {
  for (let k = resolvedBase; k < resolvedTop; k++) {
    const values = RESOLVED_VALUES[k];
    if (values !== undefined) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- every resolved entry has a component
      holdFieldValues(storage, RESOLVED_COMPS[k]!, values);
    }
  }
}

/**
 * Drop the resolved entries from `resolvedBase` up, releasing the scratch's
 * references to caller-supplied value records and to their components so the
 * module-level arrays do not pin them between calls.
 *
 * @param resolvedBase - The `resolvedTop` captured before `resolveEnableOverrides` ran.
 */
function releaseResolved(resolvedBase: number): void {
  for (let k = resolvedBase; k < resolvedTop; k++) {
    RESOLVED_VALUES[k] = undefined;
    RESOLVED_COMPS[k] = undefined;
  }
  resolvedTop = resolvedBase;
}

/**
 * Apply the record form of `enable` to one entity: resolve every entry, write every field
 * value, then set the combined presence bits with one mask write in the entity's current row.
 *
 * @param storage - Storage the entity lives in; its mask, columns, and matcher caches are
 *   updated in place.
 * @param id - Entity to enable on, already validated against `storage`.
 * @param record - Record grammar `{Name: values | true | false}`.
 * @throws If a key names no component on the archetype, a relation, or a non-optional
 *   component; the row is left unchanged
 * @throws If DEBUG and a getter on `record` or on a values record despawned the entity; no presence
 *   bit is set
 * @throws Whatever a getter on `record` or on a values record throws; the fields written before
 *   it stay written and no presence bit is set
 */
function enableRecord(
  storage: Storage,
  id: EntityId,
  record: Record<string, Record<string, unknown> | boolean>,
): void {
  const resolvedBase = resolvedTop;
  const bits = resolveEnableOverrides(storage, record);
  try {
    writeResolvedValues(storage, id, resolvedBase);
  } finally {
    releaseResolved(resolvedBase);
  }
  // A getter on the record itself can despawn the entity with no value write to notice it.
  validateEntity(storage, id);
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the entity is alive, so its sparse slot is populated
  applyMaskOr(storage, storage.sparse[entityIndex(id)]!, bits);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Enable an optional component on an entity.
 *
 * With `values`, writes exactly the listed fields on top of the current slot
 * values (merge); with no values it is a pure bit flip exposing whatever the
 * slot holds — declared defaults on a fresh row, retained values after a
 * `disable`. Idempotent.
 *
 * The record form (`{Shield: {hp: 75}, Stunned: true, Slowed: false}`)
 * enables per entry: `true` resumes, `false` skips, a record enables and
 * patches. It resolves every entry before mutating and applies one combined
 * mask write. The world form dispatches by id to the owning storage.
 *
 * @param storage - Storage the entity lives in (storage form), or the world that owns it (world
 *   form, dispatched by id to the owning storage).
 * @param id - Generational id of the entity to enable on.
 * @param comp - Optional component to enable; the record form passes a `{name: values}` record
 *   here instead.
 * @param values - Fields to patch on top of the current slot values; omit for a pure bit flip.
 *   Not accepted by the record form, which carries values per entry.
 * @throws If a component is not optional on the archetype; the row is unchanged
 * @throws If a component is a relation (link/unlink own relation toggles); the row is unchanged
 * @throws If a record key names no component on the archetype; the row is unchanged
 * @throws If DEBUG and the entity ID is stale
 * @throws If DEBUG and the entity belongs to another storage (storage form)
 * @throws If DEBUG and a getter on `values` or on the record despawned the entity
 * @throws Whatever a getter on `values` or on the record throws; the fields written before it stay
 *   written and no presence bit is set
 */
export function enable<S extends Storage, C extends ComponentDescriptor>(
  storage: S,
  id: EntityId,
  comp: CheckOptional<C, AllNames<ArchetypeOfStorage<S>>, OptionalNames<ArchetypeOfStorage<S>>>,
  values?: Partial<ComponentFields<C>>,
): void;
export function enable<S extends Storage>(
  storage: S,
  id: EntityId,
  overrides: OptionalOverridesFor<ArchetypeOfStorage<S>> & { readonly __ecstatic_name?: never },
): void;
export function enable(
  world: World,
  id: EntityId,
  comp: ComponentDescriptor,
  values?: Record<string, unknown>,
): void;
export function enable(
  world: World,
  id: EntityId,
  overrides: Record<string, Record<string, unknown> | boolean> & {
    readonly __ecstatic_name?: never;
  },
): void;
// The `| string` third-parameter arm and the widened `values?: object` exist
// only to absorb CheckOptional's sentence-error types and the per-component
// Partial field records for overload compatibility — a string can never
// arrive at runtime (every overload rejects it).
export function enable(
  storageOrWorld: Storage | World,
  id: EntityId,
  compOrRecord: ComponentDescriptor | Record<string, Record<string, unknown> | boolean> | string,
  values?: object,
): void {
  const storage = resolveEntityArch(storageOrWorld, id);

  if (!isComponentDescriptor(compOrRecord)) {
    // Record form: { Shield: { hp: 75 }, Stunned: true } or { Shield: true }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the record overloads type this; the impl's `string` arm exists solely for sentence-error types
    enableRecord(storage, id, compOrRecord as Record<string, Record<string, unknown> | boolean>);
    return;
  }

  rejectRelation(compOrRecord, "link");
  const bit = optionalBit(storage, compOrRecord);
  if (values !== undefined) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the overload signatures type values as the component's partial field record
    writeFieldOverrides(storage, id, compOrRecord, values as Record<string, unknown>);
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the entity is alive, so its sparse slot is populated
  applyMaskOr(storage, storage.sparse[entityIndex(id)]!, bit);
}

/**
 * Disable one or more optional components on an entity.
 *
 * Clears the presence bit(s) and touches no data: a later `enable` with no
 * values resumes the retained slot values. The array form applies one
 * combined mask write and pre-validates every element before mutating —
 * an invalid element leaves the mask untouched. Idempotent. The world form
 * dispatches by id to the owning storage.
 *
 * @param storage - Storage the entity lives in (storage form), or the world that owns it (world
 *   form, dispatched by id to the owning storage).
 * @param id - Generational id of the entity to disable on.
 * @param comp - Optional component to disable, or (array form) a non-empty list of them; slot
 *   data is left intact either way.
 * @throws If any component is not optional on the archetype
 * @throws If any component is a relation (link/unlink own relation toggles)
 * @throws If the array form is given an empty list
 * @throws If DEBUG and the entity ID is stale
 * @throws If DEBUG and the entity belongs to another storage (storage form)
 */
export function disable<S extends Storage, C extends ComponentDescriptor>(
  storage: S,
  id: EntityId,
  comp: CheckOptional<C, AllNames<ArchetypeOfStorage<S>>, OptionalNames<ArchetypeOfStorage<S>>>,
): void;
export function disable<
  S extends Storage,
  const Cs extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
>(
  storage: S,
  id: EntityId,
  comps: [...Cs] &
    CheckOptionalList<AllNames<ArchetypeOfStorage<S>>, OptionalNames<ArchetypeOfStorage<S>>, Cs>,
): void;
export function disable(
  world: World,
  id: EntityId,
  comps: ComponentDescriptor | ComponentDescriptor[],
): void;
// `| string` as in enable: absorbs sentence-error types only.
export function disable(
  storageOrWorld: Storage | World,
  id: EntityId,
  compOrArray: ComponentDescriptor | readonly ComponentDescriptor[] | string,
): void {
  const storage = resolveEntityArch(storageOrWorld, id);
  // oxlint-disable-next-line typescript/no-non-null-assertion -- id validated by resolveEntityArch
  const di = storage.sparse[entityIndex(id)]!;

  if (isComponentDescriptor(compOrArray)) {
    rejectRelation(compOrArray, "unlink");
    disableOne(storage, di, compOrArray);
    return;
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the public overloads only admit component arrays here; the impl's `string` arm exists solely for sentence-error types
  const comps = compOrArray as readonly ComponentDescriptor[];

  if (comps.length === 0) {
    throw new Error(ERROR_DISABLE_EMPTY);
  }

  applyMaskAnd(storage, di, combineDisableBits(storage, comps));
}

/**
 * Pre-validate `comps` as optionals on the storage and accumulate their
 * presence bits. Mutates nothing.
 *
 * @param storage - Storage whose optional bit tables validate and resolve each component.
 * @param comps - Components to disable; every one must be an optional of the archetype.
 * @returns The OR of the presence bits.
 * @throws If any component is a relation (link/unlink own relation toggles)
 * @throws If any component is not optional on the archetype
 */
function combineDisableBits(storage: Storage, comps: readonly ComponentDescriptor[]): number {
  let combinedBit = 0;
  for (const comp of comps) {
    rejectRelation(comp, "unlink");
    combinedBit |= optionalBit(storage, comp);
  }
  return combinedBit;
}

// ---------------------------------------------------------------------------
// Batch toggles
// ---------------------------------------------------------------------------

/**
 * Resolve and validate every listed id (staleness, ownership — DEBUG-gated),
 * caching dense indices in the module scratch. Changes no row.
 *
 * @param storage - Storage every listed id must belong to.
 * @param ids - Entity ids to resolve; their dense rows land in `BATCH_DENSE_INDICES[0, length)`
 *   until the next call overwrites them.
 * @throws If DEBUG and an id is stale
 * @throws If DEBUG and an entity belongs to another storage
 */
function resolveBatchIndices(storage: Storage, ids: readonly EntityId[]): void {
  const sparse = storage.sparse;
  for (let k = 0; k < ids.length; k++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- k < ids.length
    const eid = ids[k]!;
    validateEntity(storage, eid);
    // oxlint-disable-next-line typescript/no-non-null-assertion -- entity validated; sparse[entityIndex] is populated
    BATCH_DENSE_INDICES[k] = sparse[entityIndex(eid)]!;
  }
}

/**
 * Enable one or more optional components on one or more entities.
 *
 * Two forms:
 * - `enableMany(storage, ids, overrides)` — apply the record grammar to
 *   exactly the listed entities; unlisted entities stay unchanged.
 * - `enableMany(storage, overrides)` — apply to every entity alive once the
 *   values have been read, in a dense loop with no per-entity ID resolution.
 *
 * Mixed resume-vs-initialize states across entities behave per-entity.
 *
 * Each declared field of a values record is read once per call, before any
 * entity changes, and every entity gets that one value: a ref field stores the
 * same reference in all of them. A call that covers no entity (an empty id
 * list, or a storage with no entities) reads no field and changes nothing.
 *
 * A getter on a values record may spawn and despawn. In the all-rows form, an
 * entity it spawns gets the values and the presence bits like the others. In
 * the ids form, only the listed entities do.
 *
 * @param storage - Storage the entities live in; its mask, columns, and matcher caches are
 *   updated in place.
 * @param ids - Entities to enable on (ids form); omitted in the all-rows form.
 * @param overrides - Record grammar `{Name: values | true | false}`: a record enables and
 *   patches, `true` resumes, `false` skips the entry.
 * @throws If a key names no component on the archetype; no row is changed
 * @throws If a key names a relation component (link/unlink own relation toggles); no row is changed
 * @throws If a key names a component that is not optional on the archetype; no row is changed
 * @throws If DEBUG and an id is stale, despawned by a getter included, or belongs to another
 *   storage (ids form); no row is changed
 * @throws Whatever a getter on `overrides` or on a values record throws; no row is changed
 */
export function enableMany<S extends Storage>(
  storage: S,
  ids: readonly EntityId[],
  overrides: OptionalOverridesFor<ArchetypeOfStorage<S>> & { readonly __ecstatic_name?: never },
): void;
export function enableMany<S extends Storage>(
  storage: S,
  overrides: OptionalOverridesFor<ArchetypeOfStorage<S>> & { readonly __ecstatic_name?: never },
): void;
export function enableMany(
  storage: Storage,
  second: readonly EntityId[] | Record<string, Record<string, unknown> | boolean>,
  third?: Record<string, Record<string, unknown> | boolean>,
): void {
  let ids: readonly EntityId[] | undefined;
  let overrides: Record<string, Record<string, unknown> | boolean>;
  if (third === undefined) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 2-arg overloads type second as the overrides record
    overrides = second as Record<string, Record<string, unknown> | boolean>;
  } else {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 3-arg overload types second as the id list
    ids = second as readonly EntityId[];
    overrides = third;
  }

  const resolvedBase = resolvedTop;
  const heldBase = heldTop();
  const bits = resolveEnableOverrides(storage, overrides);
  try {
    const covered = ids === undefined ? storage.n : ids.length;
    if (covered === 0) {
      return;
    }
    holdResolvedValues(storage, resolvedBase);
    if (ids === undefined) {
      enableAllRows(storage, heldBase, bits);
    } else {
      enableListedRows(storage, ids, heldBase, bits);
    }
  } finally {
    releaseHeld(heldBase);
    releaseResolved(resolvedBase);
  }
}

/**
 * The all-rows form of `enableMany`, once the values are held: write them to every row and set the
 * presence bits. Runs no user code.
 *
 * @param storage - Storage whose entities are all enabled; its mask, columns, and matcher caches
 *   are updated in place.
 * @param heldBase - First held slot of the call's values.
 * @param bits - Combined presence bits of the resolved components.
 */
function enableAllRows(storage: Storage, heldBase: number, bits: number): void {
  const n = storage.n;
  writeHeldFields(heldBase, heldTop(), 0, n);
  const entityMask = storage.mask;
  for (let di = 0; di < n; di++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- di < n
    entityMask[di] = entityMask[di]! | bits;
  }
  refreshMatchersAll(storage, bits);
}

/**
 * The ids form of `enableMany`, once the values are held: resolve every row, then write the values
 * and set the presence bits. Runs no user code, so the rows stay valid for the whole write.
 *
 * @param storage - Storage the entities live in; its mask, columns, and matcher caches are updated
 *   in place.
 * @param ids - Entities to enable on.
 * @param heldBase - First held slot of the call's values.
 * @param bits - Combined presence bits of the resolved components.
 * @throws If DEBUG and an id is stale or belongs to another storage; no row has been changed
 */
function enableListedRows(
  storage: Storage,
  ids: readonly EntityId[],
  heldBase: number,
  bits: number,
): void {
  resolveBatchIndices(storage, ids);
  const rowCount = ids.length;
  writeHeldFieldsAt(heldBase, heldTop(), BATCH_DENSE_INDICES, rowCount);
  const entityMask = storage.mask;
  for (let k = 0; k < rowCount; k++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- k < rowCount; resolveBatchIndices populated BATCH_DENSE_INDICES[0..rowCount)
    const di = BATCH_DENSE_INDICES[k]!;
    // oxlint-disable-next-line typescript/no-non-null-assertion -- di is a live dense row
    entityMask[di] = entityMask[di]! | bits;
  }
  refreshMatchersRows(storage, BATCH_DENSE_INDICES, rowCount, bits);
}

/**
 * Disable one or more optional components on one or more entities.
 *
 * Two forms:
 * - `disableMany(storage, ids, comps)` — disable on exactly the listed
 *   entities; unlisted entities stay unchanged.
 * - `disableMany(storage, comps)` — disable on every row via a dense loop
 *   with no per-entity ID resolution.
 *
 * Everything is validated before anything mutates. An empty archetype is a
 * graceful no-op.
 *
 * @param storage - Storage the entities live in; its mask and matcher caches are updated in place.
 * @param ids - Entities to disable on (ids form); omitted in the all-rows form.
 * @param comps - Non-empty list of optional components to disable; slot data is left intact.
 * @throws If given an empty component list
 * @throws If any component is a relation (link/unlink own relation toggles)
 * @throws If any component is not optional on the archetype
 * @throws If DEBUG and an id is stale or belongs to another storage (ids form)
 */
export function disableMany<
  S extends Storage,
  const Cs extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
>(
  storage: S,
  ids: readonly EntityId[],
  comps: [...Cs] &
    CheckOptionalList<AllNames<ArchetypeOfStorage<S>>, OptionalNames<ArchetypeOfStorage<S>>, Cs>,
): void;
export function disableMany<
  S extends Storage,
  const Cs extends readonly [ComponentDescriptor, ...ComponentDescriptor[]],
>(
  storage: S,
  comps: [...Cs] &
    CheckOptionalList<AllNames<ArchetypeOfStorage<S>>, OptionalNames<ArchetypeOfStorage<S>>, Cs>,
): void;
export function disableMany(
  storage: Storage,
  second: readonly EntityId[] | readonly ComponentDescriptor[],
  third?: readonly ComponentDescriptor[],
): void {
  let ids: readonly EntityId[] | undefined;
  let comps: readonly ComponentDescriptor[];
  if (third === undefined) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 2-arg overload types second as the component list
    comps = second as readonly ComponentDescriptor[];
  } else {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 3-arg overload types second as the id list
    ids = second as readonly EntityId[];
    comps = third;
  }

  if (comps.length === 0) {
    throw new Error(ERROR_DISABLE_MANY_EMPTY);
  }

  const combinedBit = combineDisableBits(storage, comps);
  const combinedNotBit = ~combinedBit;

  const entityMask = storage.mask;
  if (ids === undefined) {
    const n = storage.n;
    for (let di = 0; di < n; di++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- di < n; entityMask is capacity-sized
      entityMask[di] = entityMask[di]! & combinedNotBit;
    }
    refreshMatchersAll(storage, combinedBit);
    return;
  }

  resolveBatchIndices(storage, ids);
  for (let k = 0; k < ids.length; k++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- k < ids.length; resolveBatchIndices populated BATCH_DENSE_INDICES[0..ids.length)
    const di = BATCH_DENSE_INDICES[k]!;
    // oxlint-disable-next-line typescript/no-non-null-assertion -- di is a valid dense index
    entityMask[di] = entityMask[di]! & combinedNotBit;
  }
  refreshMatchersRows(storage, BATCH_DENSE_INDICES, ids.length, combinedBit);
}

// ---------------------------------------------------------------------------
// Field writes
// ---------------------------------------------------------------------------

/**
 * Write a component's field values into an entity's row, each declared field read exactly once.
 * The row is resolved again after every read.
 *
 * A getter may spawn into the storage, growing it and replacing its column
 * arrays, or despawn an entity, moving another one into a different dense row.
 * Each write here takes its column from the field's `FieldColumn`, which growth
 * updates in place, and resolves the entity's row after the value is read, so
 * no write to a live entity lands in a dropped array or a row it has left.
 *
 * @param storage - Storage the entity lives in.
 * @param id - The entity written. It must stay alive until the last read; only debug builds check.
 * @param columns - The component's field columns, from `storage.fieldColumns`.
 * @param values - Fields to patch, stored by reference (no clone); a field absent from the
 *   record or set to `undefined` keeps its current slot value.
 * @throws If DEBUG and a getter on `values` despawned the entity; the fields before it are
 *   already written
 * @throws Whatever a getter on `values` throws; the fields before it are already written
 */
function writeColumnValues(
  storage: Storage,
  id: EntityId,
  columns: readonly FieldColumn[],
  values: Record<string, unknown>,
): void {
  const index = entityIndex(id);
  for (let i = 0; i < columns.length; i++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- i < columns.length
    const column = columns[i]!;
    const value = values[column.field];
    if (DEBUG && !alive(storage, id)) {
      throw new Error(ERROR_STALE_ENTITY_ID);
    }
    if (value !== undefined) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a live entity's sparse slot is populated, and DEBUG checked it is alive; NDEBUG treats a dead entity as caller error
      writeSlot(column.array, storage.sparse[index]!, value);
    }
  }
}

/**
 * Write a component's field values into an entity's row; see {@link writeColumnValues}. A tag
 * has no columns, so its values are never read.
 *
 * @param storage - Storage the entity lives in.
 * @param id - The entity written.
 * @param comp - Component whose fields are written.
 * @param values - Fields to patch, each declared field read once.
 * @throws If DEBUG and a getter on `values` despawned the entity
 * @throws Whatever a getter on `values` throws; the fields before it are already written
 */
export function writeFieldOverrides(
  storage: Storage,
  id: EntityId,
  comp: ComponentDescriptor,
  values: Record<string, unknown>,
): void {
  const columns = storage.fieldColumns.get(comp);
  if (columns !== undefined) {
    writeColumnValues(storage, id, columns, values);
  }
}

function writeSlot(col: { [i: number]: unknown }, row: number, value: unknown): void {
  col[row] = value;
}
