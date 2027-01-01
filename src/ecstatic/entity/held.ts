/**
 * Values read from a caller's records before the write that stores them.
 *
 * `spawn`, `spawnMany`, `enableMany` and the record form of `set` read every value from the
 * caller's record here first, and only then resolve the dense rows they write, with no user code in
 * between. A getter on the record may spawn into the storage, growing it and replacing its column
 * arrays, or despawn an entity, moving another one into a different dense row; a row resolved
 * before the getter ran would then receive the write in the wrong place. `link` and the
 * single-entity `enable` hold nothing: they resolve the row again after each read.
 *
 * The first three hold each read value next to its field's `FieldColumn`. Growth
 * swaps the new array into the same `FieldColumn`, so a held column still names the
 * live array when the write runs, and the write is one flat pass over the frame.
 * `set` holds the values alone, one slot per declared field: it reads them
 * before it knows that the storage has columns for the component.
 *
 * A stack: a getter that calls one of them while its caller's values are being
 * read holds its own above them and releases back to where it started, so the
 * caller's held values are never overwritten. Reused across calls, so the stack
 * allocates nothing once it has reached its deepest nesting.
 */

import type { ComponentDescriptor } from "../component.js";
import type { FieldColumn, Storage } from "../world.js";

const held: unknown[] = [];
let top = 0;

/**
 * The first free slot of the held stack.
 *
 * @returns The slot the next hold writes; capture it before holding a frame, then pass it to
 *   {@link writeHeldFields}, {@link writeHeldFieldsAt} or {@link writeHeldRecord}, and to
 *   {@link releaseHeld}.
 */
export function heldTop(): number {
  return top;
}

/**
 * Push one value onto the held stack.
 *
 * @param value - The value to hold: one read from the caller's record, or one derived from it.
 */
export function hold(value: unknown): void {
  held[top] = value;
  top += 1;
}

/**
 * Read one held value.
 *
 * @param slot - A slot below {@link heldTop}.
 * @returns The value held in `slot`.
 */
export function heldValue(slot: number): unknown {
  return held[slot];
}

/**
 * Read a component's field values from a caller's record onto the held stack: each declared
 * field once, in column order, holding its column and its value when the value is not
 * `undefined`. A tag has no columns and holds nothing.
 *
 * @param storage - Storage whose `fieldColumns` name the component's columns.
 * @param comp - Component whose declared fields are read.
 * @param values - The caller's record; a field it leaves absent or `undefined` holds nothing, so
 *   its column keeps what it has.
 * @throws Whatever a getter on `values` throws; the caller releases its frame
 */
export function holdFieldValues(
  storage: Storage,
  comp: ComponentDescriptor,
  values: Record<string, unknown>,
): void {
  const columns = storage.fieldColumns.get(comp);
  if (columns === undefined) {
    return;
  }
  const fields = comp.__ecstatic_fields;
  for (let i = 0; i < fields.length; i++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- i < fields.length
    const value = values[fields[i]!];
    if (value !== undefined) {
      held[top] = columns[i];
      held[top + 1] = value;
      top += 2;
    }
  }
}

/**
 * Read every declared field of a component from a caller's record onto the held stack: each field
 * once, in `__ecstatic_fields` order, one slot per field. A tag declares no fields and holds
 * nothing.
 *
 * @param comp - Component whose declared fields are read; it need not be on any storage.
 * @param values - The caller's record. A property that names no declared field is never read; a
 *   field that is absent or `undefined` holds `undefined`.
 * @returns The index in `__ecstatic_fields` of the first field the record names, or -1 when it
 *   names none. A record names a field it owns or inherits, whatever the value.
 * @throws Whatever a getter on `values` throws; the caller releases its frame
 */
export function holdRecordValues(
  comp: ComponentDescriptor,
  values: Record<string, unknown>,
): number {
  const fields = comp.__ecstatic_fields;
  let firstNamed = -1;
  for (let i = 0; i < fields.length; i++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- i < fields.length
    const field = fields[i]!;
    const value = values[field];
    hold(value);
    if (firstNamed === -1 && (value !== undefined || field in values)) {
      firstNamed = i;
    }
  }
  return firstNamed;
}

/**
 * Hold a required component's birth values: each declared field's value from the record when
 * it is not `undefined`, else its declared default, with its column. A ref field with neither
 * holds nothing, keeping the slot despawn cleared. A tag has no columns and holds nothing.
 *
 * @param storage - Storage whose `fieldColumns` name the component's columns.
 * @param comp - Required component whose fields are held.
 * @param record - The component's override record, each declared field read once, or
 *   `undefined` to hold the defaults.
 * @throws Whatever a getter on `record` throws; the caller releases its frame
 */
export function holdBirthValues(
  storage: Storage,
  comp: ComponentDescriptor,
  record: Record<string, unknown> | undefined,
): void {
  const columns = storage.fieldColumns.get(comp);
  if (columns === undefined) {
    return;
  }
  const fields = comp.__ecstatic_fields;
  const defaultValues = comp.__ecstatic_default_values;
  const isRef = comp.__ecstatic_is_reference;
  for (let i = 0; i < fields.length; i++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- i < fields.length
    let value = record?.[fields[i]!];
    if (value === undefined) {
      if (isRef[i] === true) {
        continue;
      }
      value = defaultValues[i];
    }
    held[top] = columns[i];
    held[top + 1] = value;
    top += 2;
  }
}

/**
 * Write the column and value pairs held from `start` to `end` into a run of consecutive rows.
 * Runs no user code.
 *
 * @param start - First held slot of the pairs.
 * @param end - Slot after the last pair.
 * @param row - First dense row written.
 * @param count - Number of consecutive rows written, each with the same values.
 */
export function writeHeldFields(start: number, end: number, row: number, count: number): void {
  for (let slot = start; slot < end; slot += 2) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- holdFieldValues and holdBirthValues hold a FieldColumn in every even slot of a pair
    const column = held[slot] as FieldColumn;
    fillRows(column.array, row, count, held[slot + 1]);
  }
}

/**
 * Write the column and value pairs held from `start` to `end` into a list of rows. Runs no user
 * code.
 *
 * @param start - First held slot of the pairs.
 * @param end - Slot after the last pair.
 * @param rows - Dense rows written, each with the same values; only `rows[0..rowCount)` are read,
 *   so a longer scratch buffer is fine.
 * @param rowCount - Number of leading entries of `rows` that are valid.
 */
export function writeHeldFieldsAt(
  start: number,
  end: number,
  rows: readonly number[],
  rowCount: number,
): void {
  for (let slot = start; slot < end; slot += 2) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- holdFieldValues holds a FieldColumn in every even slot of a pair
    const column = held[slot] as FieldColumn;
    const col: { [i: number]: unknown } = column.array;
    const value = held[slot + 1];
    for (let k = 0; k < rowCount; k++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- k < rowCount
      col[rows[k]!] = value;
    }
  }
}

/**
 * Write the values {@link holdRecordValues} held into one row. Runs no user code.
 *
 * @param start - Held slot of the component's first declared field.
 * @param comp - Component whose fields were held.
 * @param columns - The component's field columns, from `storage.fieldColumns`.
 * @param row - Dense row written. A field held as `undefined` keeps its current value there; a
 *   boolean field stores `true` as 1 and any other value as 0.
 */
export function writeHeldRecord(
  start: number,
  comp: ComponentDescriptor,
  columns: readonly FieldColumn[],
  row: number,
): void {
  const defaultValues = comp.__ecstatic_default_values;
  for (let i = 0; i < columns.length; i++) {
    const value = held[start + i];
    if (value === undefined) {
      continue;
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- i < columns.length
    const col: { [i: number]: unknown } = columns[i]!.array;
    if (typeof defaultValues[i] === "boolean") {
      col[row] = value === true ? 1 : 0;
    } else {
      col[row] = value;
    }
  }
}

/**
 * Release every slot from `base` up, so the stack does not keep a caller's
 * values alive between calls.
 *
 * @param base - The {@link heldTop} captured before the frame was held.
 */
export function releaseHeld(base: number): void {
  for (let slot = base; slot < top; slot++) {
    held[slot] = undefined;
  }
  top = base;
}

/**
 * Write one value into a run of consecutive rows of a column.
 *
 * @param col - Column written.
 * @param row - First dense row written.
 * @param count - Number of consecutive rows written.
 * @param value - The value every row gets.
 */
export function fillRows(
  col: { [i: number]: unknown },
  row: number,
  count: number,
  value: unknown,
): void {
  for (let i = 0; i < count; i++) {
    col[row + i] = value;
  }
}
