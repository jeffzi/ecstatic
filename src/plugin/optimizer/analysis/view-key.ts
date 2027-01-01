import type { ElementAccessExpression, PropertyAccessExpression } from "typescript/ast";
import { isPropertyAccessExpression } from "typescript/ast/is";

import { type ArchShape, type Component, componentField, shapeComponent } from "../facts.js";
import { literalElementKey } from "./roles.js";

/** The view key that reads the entity's id rather than a component. */
export const ID_KEY = "id";

/** The storage a view's keys are read against, beside the others its loop lists. */
export interface ListedStorage {
  /** The storage's shape; undefined when no shape resolved. */
  readonly shape: ArchShape | undefined;
  /** The shapes of every storage the loop lists, `shape` included. */
  readonly listed: readonly ArchShape[];
}

/** What a storage holds under one view key. */
export interface SlotInfo {
  /**
   * The components that declare the slot's fields: the storage's own, or for an absent slot those the
   * other listed storages hold under the key. Empty when no shape resolved.
   */
  readonly comps: readonly Component[];
  readonly tag: boolean;
  /** Set when the storage lacks the component and another listed storage holds it. */
  readonly absent: boolean;
}

/**
 * What a storage holds under a view key.
 *
 * @param storage - The storage, with the shapes its loop lists.
 * @param comp - The key.
 * @returns The slot, or undefined when no listed storage holds a component of that name. An absent
 *   slot is a tag when every storage holding the component holds a tag. With no shape resolved,
 *   every key reads as a data slot.
 */
export function slotInfo({ shape, listed }: ListedStorage, comp: string): SlotInfo | undefined {
  if (shape === undefined) return { comps: [], tag: false, absent: false };
  const own = shapeComponent(shape, comp);
  const comps = own === undefined ? componentsNamed(listed, comp) : [own];
  if (comps.length === 0) return undefined;
  const tag = comps.every(({ fields }) => fields.length === 0);
  return { comps, tag, absent: own === undefined };
}

function componentsNamed(shapes: readonly ArchShape[], name: string): Component[] {
  return shapes.flatMap((shape) => shapeComponent(shape, name) ?? []);
}

/** A field of a slot. */
export interface FieldInfo {
  readonly name: string;
  /** Whether the storage holds the field as a boolean; never set for an absent slot. */
  readonly boolean: boolean;
}

/**
 * A slot's field.
 *
 * @param slot - The slot.
 * @param name - The field's name.
 * @returns The field, or undefined when the storage's component lacks it, and for an absent slot
 *   when every listed storage's component does. With no shape resolved, every name is a field of
 *   unknown kind.
 */
export function slotField({ comps, absent }: SlotInfo, name: string): FieldInfo | undefined {
  const fields = comps.flatMap((comp) => componentField(comp, name) ?? []);
  if (comps.length > 0 && fields.length === 0) return undefined;
  return { name, boolean: !absent && fields[0]?.kind === "boolean" };
}

/**
 * The key an access reads from the view: `e.K`, or `e["C"]`, the only way to reach a component whose
 * name is no identifier.
 *
 * @param access - The access to read.
 * @param onView - Whether the access's receiver, past parentheses and non-null assertions, is the
 *   view, as decided by the caller.
 * @param shapes - The shapes of every storage the loop lists; empty when none resolved.
 * @returns The name in `e.K`, or the literal in `e["C"]` when it names a component of `shapes` or
 *   `shapes` is empty. Undefined for a receiver other than the view, an optional access such as
 *   `e?.K`, the literal key `e["id"]`, and every other element access.
 */
export function viewKey(
  access: PropertyAccessExpression | ElementAccessExpression,
  onView: boolean,
  shapes: readonly ArchShape[],
): string | undefined {
  if (!onView || access.questionDotToken !== undefined) return undefined;
  if (isPropertyAccessExpression(access)) return access.name.text;
  const key = literalElementKey(access);
  if (key === undefined || key === ID_KEY) return undefined;
  return shapes.length === 0 || componentsNamed(shapes, key).length > 0 ? key : undefined;
}
