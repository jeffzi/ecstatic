/**
 * A relation's columns on a storage: the record `link`, `unlink` and `getTarget` reach the target
 * column through.
 */

import type { ComponentDescriptor } from "../component.js";
import type { SoAColumns, Storage } from "../world.js";

/** Thrown by link/unlink/getTarget when the entity's archetype lacks the relation. */
export const ERROR_RELATION_NOT_ON_ARCHETYPE = "relation not on this entity's archetype";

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
