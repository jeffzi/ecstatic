/**
 * Relation system: one-to-one typed entity links.
 *
 * A relation is a component with a reserved `target` SoA column (created at
 * archetype registration) and an optional set of target constraints. Relation
 * names share the component name namespace, and a relation descriptor slots
 * into archetype tuples like any component descriptor.
 */

import {
  type Component,
  type ComponentDescriptor,
  createDescriptor,
  type FieldDefault,
  type FieldDescriptor,
  type InferFieldValue,
} from "./component.js";
import type { EntityId } from "./entity-id.js";

/** Full runtime descriptor for a registered relation. */
export interface RelationDescriptor extends ComponentDescriptor {
  readonly isRelation: true;
  readonly constraints: ComponentDescriptor[];
}

/**
 * The relation's synthetic `target` field descriptor: readable through `get`
 * like any field, but branded so `set` can reject writes at compile time —
 * the target column is written only by `spawn`, `link`, `unlink` and the
 * runtime's own cleanup.
 */
export interface RelationTargetFieldDescriptor extends FieldDescriptor<EntityId> {
  readonly __ecstatic_relation_target: true;
}

/**
 * A typed entity-link descriptor. Extends `Component<N, T>` so it slots into
 * archetype tuples unchanged — the synthetic `target` field joins the data
 * fields in the mapped field descriptors (branded so `set` rejects
 * it). The `__ecstatic_relation_meta` slot is additive: its presence is what
 * distinguishes a relation from a plain component at the type level.
 *
 * @typeParam N - Literal string name (e.g. `"Owner"`).
 * @typeParam T - Shape of the relation's extra data fields. `{}` for pure links.
 * @typeParam Constraints - Components the target entity must have. `[]` admits any entity.
 */
export type Relation<
  N extends string = string,
  T extends object = object,
  Constraints extends readonly Component[] = readonly Component[],
> = Component<N, T & { target: EntityId }> & {
  readonly __ecstatic_relation_meta: { constraints: Constraints; fields: T };
  readonly target: RelationTargetFieldDescriptor;
};

/** Component tuple a relation's targets must carry; `never` when `R` is not a `Relation`. */
export type RelationConstraints<R> = R extends {
  readonly __ecstatic_relation_meta: { constraints: infer C extends readonly Component[] };
}
  ? C
  : never;

/** Extracts the data-fields record (without `target`) from a `Relation`. */
export type RelationFields<R> = R extends {
  readonly __ecstatic_relation_meta: { fields: infer T extends object };
}
  ? T
  : never;

/**
 * Compile-time rejection of a `target` key in relation defaults — `target` is
 * reserved for the relation's link column.
 */
export type CheckRelationTarget<T> = "target" extends keyof T
  ? {
      readonly __reserved_target_error: "The field name 'target' is reserved for relation targets";
    }
  : object;

/** Empty data-fields shape for pure links (intersects cleanly with the target slot). */
// oxlint-disable-next-line typescript/no-generated-empty-object-type -- {} is the intent: it must add no keys when intersected with the target slot
type NoFields = NonNullable<unknown>;

/** Keys `relation()` sets on the descriptor, where a data field of the same name would collide. */
const RESERVED_FIELD_NAMES = ["target", "isRelation", "constraints"] as const;

/**
 * Narrow an unknown value to a relation descriptor.
 *
 * Use this at runtime to distinguish relations from plain components when the
 * static type is unknown (e.g. registration wiring, reverse-map traversal).
 *
 * @param value - Any value, typically a component descriptor whose
 *   relation-ness is not known statically.
 * @returns The same object typed as a relation descriptor when it carries the
 *   `isRelation` flag that `relation()` sets, `undefined` for anything else,
 *   plain components included.
 */
export function getRelationMeta(value: unknown): RelationDescriptor | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  if (!("isRelation" in value) || value.isRelation !== true) {
    return undefined;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the isRelation flag is only set by relation()
  return value as RelationDescriptor;
}

/**
 * Define a one-to-one relation descriptor.
 *
 * - `relation("Name")` — pure link, no data fields, no constraints.
 * - `relation("Name", [Comp])` — constrains target entity to have the given components.
 * - `relation("Name", { offsetX: 0 })` — data-carrying relation with no constraints (two-arg shorthand).
 * - `relation("Name", [Comp], { offsetX: 0 })` — data-carrying relation with constraints.
 *
 * `target`, `isRelation` and `constraints` are reserved field names. A
 * `defaults` key named `target` is also rejected at compile time.
 *
 * @param name - Relation name, shared with the component name namespace; its
 *   literal type becomes the descriptor's `N`.
 * @param constraints - Components the target entity must have; omit for an
 *   unconstrained relation. The array is copied, so changing it afterwards does
 *   not reach the relation.
 * @param defaults - Data-field defaults for the relation: a scalar, `ref()`, or
 *   a width marker per field.
 * @returns A relation descriptor that slots into archetype tuples; re-declaring
 *   an identical shape returns the already-registered object.
 * @throws If `defaults` is not a plain object.
 * @throws If `defaults` has a field named `target`, `isRelation` or
 *   `constraints`.
 * @throws If a field name is not an ASCII identifier, is an own property name of
 *   `Object.prototype` (`constructor`, `toString`, `__proto__` and the rest), or
 *   starts with `__ecstatic_`.
 * @throws If a default is an object or array that neither `ref()` nor a width
 *   constructor made.
 * @throws If `name` is already registered with a different shape.
 */
export function relation<N extends string>(name: N): Relation<N, NoFields, []>;
export function relation<N extends string, T extends Record<string, FieldDefault>>(
  name: N,
  defaults: (T extends readonly unknown[] ? never : T) & CheckRelationTarget<T>,
): Relation<N, { [K in keyof T]: InferFieldValue<T[K]> }, []>;
export function relation<N extends string, Comps extends Component[]>(
  name: N,
  constraints: [...Comps],
): Relation<N, NoFields, Comps>;
export function relation<
  N extends string,
  Comps extends Component[],
  T extends Record<string, FieldDefault>,
>(
  name: N,
  constraints: [...Comps],
  defaults: T & CheckRelationTarget<T>,
): Relation<N, { [K in keyof T]: InferFieldValue<T[K]> }, Comps>;
export function relation(
  name: string,
  constraintsOrDefaults?: ComponentDescriptor[] | Record<string, unknown>,
  maybeDefaults?: Record<string, unknown>,
): unknown {
  const hasConstraints = Array.isArray(constraintsOrDefaults);

  const constraints: ComponentDescriptor[] = hasConstraints ? constraintsOrDefaults : [];

  const defaults: Record<string, unknown> =
    maybeDefaults ?? (hasConstraints ? {} : (constraintsOrDefaults ?? {}));

  for (const fieldName of RESERVED_FIELD_NAMES) {
    if (fieldName in defaults) {
      throw new Error(`relation field name '${fieldName}' is reserved: ${name}`);
    }
  }

  const descriptor = createDescriptor(name, defaults, constraints);

  // Idempotent path: descriptor already has target from a prior registration
  if (!("target" in descriptor)) {
    descriptor["target"] = {
      __ecstatic_component: descriptor,
      __ecstatic_field: "target",
    };
  }

  return descriptor;
}
