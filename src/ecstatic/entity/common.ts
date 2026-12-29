/**
 * Common entity operations: staleness checks, storage and relation column resolution.
 */

import type { ComponentDescriptor } from "../component.js";
import { DEBUG } from "../debug.js";
import type { EntityId } from "../entity-id.js";
import { entityIndex } from "../entity-id.js";
import {
  ERROR_RELATION_NOT_ON_ARCHETYPE,
  ERROR_STALE_ENTITY_ID,
  ERROR_WRONG_STORAGE,
} from "../errors.js";
import type { SoAColumns, Storage, WorldState } from "../world.js";

/**
 * Test whether the packed generation in `id` matches the world's generation table.
 *
 * A free slot's entry is its next id negated, and the entry of a slot never spawned into equals no
 * id, so no id matches a slot that holds no entity, 0 included.
 *
 * The comparison has a bound: a slot has 1,023 generations, so a despawned id matches again once
 * its slot has been despawned 1,023 times since the id was issued, the id's own despawn included,
 * and then taken by a new entity.
 *
 * Works across storages in the same world: the entity is alive in that world
 * regardless of which storage is queried (as long as the storage is from the same world).
 *
 * @param storageOrWorld - A Storage (or World with generation array alias)
 * @param id - The entity ID to check
 * @returns `true` when `id` matches its slot's current generation, which up to that bound means
 *   the entity has not been despawned; `false` otherwise.
 */
export function alive(
  storageOrWorld: Storage | { generation: Float64Array },
  id: EntityId,
): boolean {
  const index = entityIndex(id);
  return storageOrWorld.generation[index] === id;
}

/**
 * Validate that an entity ID is alive and belongs to the given storage (under DEBUG).
 *
 * @param storage - The storage to validate against
 * @param id - The entity ID to check
 * @throws If DEBUG and the ID is stale
 * @throws If DEBUG and the entity belongs to another storage
 */
export function validateEntity(storage: Storage, id: EntityId): void {
  if (!DEBUG) return;

  const index = entityIndex(id);

  if (storage.generation[index] !== id) {
    throw new Error(ERROR_STALE_ENTITY_ID);
  }

  if (storage.world.entityArch[index] !== storage) {
    throw new Error(ERROR_WRONG_STORAGE);
  }
}

/**
 * Resolve the storage for an entity given either a Storage or World.
 *
 * @param storageOrWorld - A storage, or the world whose `entityArch` resolves it
 * @param id - The entity ID
 * @returns The given storage once validated, or for a world the storage from `entityArch`
 * @throws If DEBUG and ID is stale or wrong storage
 */
export function resolveEntityArch(storageOrWorld: Storage | WorldState, id: EntityId): Storage {
  // A Storage carries a `world` backref; a WorldState does not
  if ("world" in storageOrWorld) {
    validateEntity(storageOrWorld, id);
    return storageOrWorld;
  }

  const index = entityIndex(id);
  if (DEBUG && storageOrWorld.generation[index] !== id) {
    throw new Error(ERROR_STALE_ENTITY_ID);
  }

  // DEBUG's stale check guarantees the slot is occupied: a free slot's entry
  // is negative, so it matches no id. Under NDEBUG a stale ID is the caller's
  // bug (same contract as the spawn/despawn hot paths)
  // oxlint-disable-next-line typescript/no-non-null-assertion -- DEBUG guard above validates occupancy; NDEBUG treats stale access as caller error
  return storageOrWorld.entityArch[index]!;
}

/**
 * Resolve a relation's column record on a storage.
 *
 * @param storage - Storage whose archetype must declare `rel` as a required
 *   or optional relation.
 * @param rel - Relation whose columns to resolve.
 * @returns The relation's column record. Growth swaps new arrays into this
 *   same record, so {@link targetColumnOf} read after a getter runs still
 *   returns the live target column.
 * @throws If the archetype does not carry the relation.
 */
export function resolveRelationColumns(storage: Storage, rel: ComponentDescriptor): SoAColumns {
  const soa = storage.columns.get(rel);
  if (soa === undefined || !(soa["target"] instanceof Float64Array)) {
    throw new Error(ERROR_RELATION_NOT_ON_ARCHETYPE);
  }
  return soa;
}

/**
 * The target column currently in a relation's column record.
 *
 * @param soa - A column record returned by {@link resolveRelationColumns}.
 * @returns The live target column, indexed by dense row.
 */
export function targetColumnOf(soa: SoAColumns): Float64Array {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- resolveRelationColumns checked the column is a Float64Array; growth replaces it with one of the same type
  return soa["target"] as Float64Array;
}
