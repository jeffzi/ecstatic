/**
 * Component system: define components with typed fields and defaults.
 * Module-level name registry returns existing descriptors for equal shapes
 * and throws on shape conflicts.
 * Fields are validated against the pattern ^[A-Za-z_][A-Za-z0-9_]*$; the own property names of
 * `Object.prototype`, `__proto__` among them, and names starting with `__ecstatic_` are reserved.
 * Field order is deterministic (byte-order sorted).
 * Reference fields hold any value, such as an entity ID, handle or object, by reference.
 * Width markers (f32, i32, etc.) select TypedArray constructors for storage.
 */

import { structurallyEqual } from "./structural-equality.js";

/** Module-level name registry: name → descriptor. Returns existing on equal shape, throws on conflict. */
const seenNames = new Map<string, Record<string, unknown>>();

/** Module-level sentinel for reference field markers, compared by identity */
const REF_SENTINEL: Record<string, never> = {};

/** Opaque marker returned by the width constructors (f32, i32, etc.), carrying the selected storage width and the wrapped value. */
export interface WidthMarker {
  readonly __ecstatic_width_marker: NumericColumnCtor;
  readonly value: number;
}

/**
 * Shape check for WidthMarker, the object a width constructor returns.
 *
 * @param v - Candidate field default. An object that carries the marker keys without a
 *   constructor is no marker, so it is rejected as an object default.
 * @returns Whether `v` is an object holding a constructor and a numeric `value`.
 */
function isWidthMarker(v: unknown): v is WidthMarker {
  return (
    v !== null &&
    typeof v === "object" &&
    "__ecstatic_width_marker" in v &&
    typeof v.__ecstatic_width_marker === "function" &&
    "value" in v &&
    typeof v.value === "number"
  );
}

/**
 * Wrap a numeric default to use Float32Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Float32Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function f32(value: number): WidthMarker {
  return { __ecstatic_width_marker: Float32Array, value };
}

/**
 * Wrap a numeric default to use Float64Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Float64Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function f64(value: number): WidthMarker {
  return { __ecstatic_width_marker: Float64Array, value };
}

/**
 * Wrap a numeric default to use Int32Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Int32Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function i32(value: number): WidthMarker {
  return { __ecstatic_width_marker: Int32Array, value };
}

/**
 * Wrap a numeric default to use Int16Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Int16Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function i16(value: number): WidthMarker {
  return { __ecstatic_width_marker: Int16Array, value };
}

/**
 * Wrap a numeric default to use Int8Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Int8Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function i8(value: number): WidthMarker {
  return { __ecstatic_width_marker: Int8Array, value };
}

/**
 * Wrap a numeric default to use Uint32Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Uint32Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function u32(value: number): WidthMarker {
  return { __ecstatic_width_marker: Uint32Array, value };
}

/**
 * Wrap a numeric default to use Uint16Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Uint16Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function u16(value: number): WidthMarker {
  return { __ecstatic_width_marker: Uint16Array, value };
}

/**
 * Wrap a numeric default to use Uint8Array storage in SoA columns.
 *
 * @param value - Default every spawned entity starts with. Kept as written, with no range or
 *   precision check; the Uint8Array column coerces it on write.
 * @returns A fresh marker object; `component()` unwraps it to `value` and records the column width.
 */
export function u8(value: number): WidthMarker {
  return { __ecstatic_width_marker: Uint8Array, value };
}

/** TypedArray constructors selectable as numeric SoA columns. */
export type NumericColumnCtor =
  | typeof Float64Array
  | typeof Float32Array
  | typeof Int32Array
  | typeof Int16Array
  | typeof Int8Array
  | typeof Uint32Array
  | typeof Uint16Array
  | typeof Uint8Array;

/**
 * Select the default TypedArray column constructor for an unmarked scalar default.
 *
 * @param value - Field default that is neither a ref marker nor a width marker.
 * @returns `Float64Array` for numbers, `Uint8Array` for booleans, or `undefined` for strings
 *   and anything else, meaning the column is a plain array.
 */
function defaultColumnCtor(value: unknown): NumericColumnCtor | undefined {
  if (typeof value === "number") {
    return Float64Array;
  }
  if (typeof value === "boolean") {
    return Uint8Array;
  }
  return undefined;
}

const FIELD_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Prefix of a descriptor's metadata keys, which share one object with the field descriptors.
 * `relation()` reserves the relation keys that lack it.
 */
const INTERNAL_KEY_PREFIX = "__ecstatic_";

/**
 * Names every object inherits, which no component field may take.
 *
 * Field writes read `values[field]` from the caller's record and keep the current value when that is
 * `undefined`. For a field named `toString`, a record that omits it would yield the inherited
 * function instead, and the write would store it.
 */
const INHERITED_NAMES: ReadonlySet<string> = new Set(
  // Read from the running engine so a name it adds to Object.prototype is reserved too
  Object.getOwnPropertyNames(Object.prototype),
);

/**
 * Validates a field name against `^[A-Za-z_][A-Za-z0-9_]*$` and the reserved names.
 *
 * Shared by `component()`, `relation()` and `resource()`. `__proto__` is reserved everywhere:
 * assigning it on a record sets the prototype instead of creating a field.
 *
 * @param kind - Declaration kind naming the field group. `"component"` covers relations and also
 *   reserves the `__ecstatic_` prefix and the own property names of `Object.prototype`. Resource
 *   fields never land on a descriptor, and resource writes read only own keys, so they may use
 *   both.
 * @param ownerName - Name of the component or resource declaring the field.
 * @param fieldName - Candidate field name.
 * @throws If `fieldName` does not match the ASCII identifier pattern.
 * @throws If `fieldName` is `__proto__`.
 * @throws If `kind` is `"component"` and `fieldName` is an own property name of `Object.prototype`
 *   or starts with `__ecstatic_`.
 */
export function validateFieldName(
  kind: "component" | "resource",
  ownerName: string,
  fieldName: string,
): void {
  if (!FIELD_NAME_PATTERN.test(fieldName)) {
    throw new Error(
      `${kind} field name must be a valid ASCII identifier (^[A-Za-z_][A-Za-z0-9_]*$): ${ownerName}.${fieldName}`,
    );
  }

  if (
    fieldName === "__proto__" ||
    (kind === "component" &&
      (INHERITED_NAMES.has(fieldName) || fieldName.startsWith(INTERNAL_KEY_PREFIX)))
  ) {
    throw new Error(`${kind} field name '${fieldName}' is reserved: ${ownerName}`);
  }
}

/**
 * Narrow a value to a record for field-default and descriptor checks.
 *
 * @param v - Any value.
 * @returns Whether `v` is a non-null object that is not an array, `Date`, `Map`, or `Set`.
 *   Instances of other classes pass.
 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !(v instanceof Map) &&
    !(v instanceof Set)
  );
}

/**
 * Check a raw `fields` argument before it is turned into a descriptor.
 *
 * @param componentName - Component being declared; used in error messages only.
 * @param fields - Raw value from the caller, before any typing.
 * @returns The same `fields` object, not a copy, narrowed to a record.
 * @throws If `fields` is not a plain object.
 * @throws Whatever {@link validateFieldName} throws for an invalid or reserved field name.
 */
function validateFields(componentName: string, fields: unknown): Record<string, unknown> {
  if (!isPlainObject(fields)) {
    throw new Error(`component fields must be an object: ${componentName}`);
  }

  for (const fieldName in fields) {
    validateFieldName("component", componentName, fieldName);
  }

  return fields;
}

/** Normalized per-field storage plan produced by classifyFieldDefault. */
interface FieldPlan {
  readonly value: unknown;
  readonly isReference: boolean;
  readonly columnCtor: NumericColumnCtor | undefined;
}

/**
 * Normalize a single field default into its per-field storage plan.
 *
 * @param defaultValue - Raw default as written in the declaration: a scalar, a `ref()` marker, or a
 *   width marker.
 * @returns A fresh plan. A ref marker yields `value: undefined` and no column constructor; a width
 *   marker yields the wrapped number and the TypedArray it selects; any other value is kept as-is
 *   with the constructor {@link defaultColumnCtor} picks.
 * @throws If `defaultValue` is an object other than a marker, arrays included: object defaults are
 *   not supported, the field has to be declared with `ref<T>()` and initialized per entity.
 */
function classifyFieldDefault(defaultValue: unknown): FieldPlan {
  if (defaultValue === REF_SENTINEL) {
    return { value: undefined, isReference: true, columnCtor: undefined };
  }

  if (isWidthMarker(defaultValue)) {
    return {
      value: defaultValue.value,
      isReference: false,
      columnCtor: defaultValue.__ecstatic_width_marker,
    };
  }

  if (typeof defaultValue === "object" && defaultValue !== null) {
    throw new Error(
      "ecstatic: object defaults are not supported; declare the field with ref<T>() and initialize it explicitly",
    );
  }

  return { value: defaultValue, isReference: false, columnCtor: defaultColumnCtor(defaultValue) };
}

/**
 * Build an unregistered descriptor from validated defaults.
 *
 * @param name - Component name; also the tail of `__ecstatic_component_key`, which is
 *   `"<length>:<name>"`.
 * @param defaults - Field defaults already checked by {@link validateFields}; field names are not
 *   re-validated here. Declaration order is irrelevant, fields are sorted by UTF-16 code unit.
 * @returns A fresh descriptor that is not in the registry; the caller decides whether to keep it
 *   ({@link resolveDescriptor} discards it when an equal one is registered).
 * @throws Whatever {@link classifyFieldDefault} throws for an unsupported default.
 */
function descriptorFromDefaults(
  name: string,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  // Sort fields by byte order (ASCII byte values, not locale-dependent)
  // JavaScript's default string sort is byte-order (UTF-16 code unit order)
  // oxlint-disable-next-line unicorn/no-array-sort -- in-place sort of a fresh array; toSorted() would copy for no reason
  const fields = Object.keys(defaults).sort();

  const defaultValues: unknown[] = [];
  const isReference: (boolean | undefined)[] = [];
  const columnCtors: (NumericColumnCtor | undefined)[] = [];

  const normalizedDefaults: Record<string, unknown> = {};

  for (const fieldName of fields) {
    const plan = classifyFieldDefault(defaults[fieldName]);
    defaultValues.push(plan.value);
    isReference.push(plan.isReference);
    columnCtors.push(plan.columnCtor);
    normalizedDefaults[fieldName] = plan.value;
  }

  const descriptor: Record<string, unknown> = {
    __ecstatic_name: name,
    __ecstatic_fields: fields,
    __ecstatic_defaults: normalizedDefaults,
    __ecstatic_default_values: defaultValues,
    __ecstatic_is_reference: isReference,
    __ecstatic_component_key: `${name.length}:${name}`,
    __ecstatic_column_ctor: columnCtors,
  };

  for (const fieldName of fields) {
    descriptor[fieldName] = {
      __ecstatic_component: descriptor,
      __ecstatic_field: fieldName,
    };
  }

  return descriptor;
}

/**
 * Create a reference-type marker for use in component field defaults.
 * Reference fields are optional by nature — they unwrap to T | undefined in all APIs.
 * Used for fields that hold entity IDs, handles, or other typed references.
 *
 * @typeParam T - Value type the field unwraps to; phantom only, never checked at runtime.
 * @returns The single module-level sentinel, identical across calls. `component()` recognizes it
 *   by identity, so a copy (spread or clone) is rejected as an object default.
 */
export function ref<T = unknown>(): RefMarker<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- branded type boundary
  return REF_SENTINEL as unknown as RefMarker<T>;
}

/** Descriptor keys whose arrays define component shape for idempotent registration. */
const SHAPE_ARRAY_KEYS = [
  "__ecstatic_fields",
  "__ecstatic_default_values",
  "__ecstatic_is_reference",
  "__ecstatic_column_ctor",
] as const;

/**
 * Compare the relation metadata of two descriptors of one name.
 *
 * @param existing - Descriptor currently in the registry.
 * @param incoming - Descriptor built from the new declaration.
 * @returns Whether both are plain components, or both are relations listing the same constraint
 *   descriptors in the same order.
 */
function constraintsMatch(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  const existingConstraints = existing["constraints"];
  const incomingConstraints = incoming["constraints"];
  // Only a relation holds an array here: a component's own field of that name is a field descriptor.
  if (!Array.isArray(existingConstraints) || !Array.isArray(incomingConstraints)) {
    return Array.isArray(existingConstraints) === Array.isArray(incomingConstraints);
  }
  return (
    existingConstraints.length === incomingConstraints.length &&
    existingConstraints.every((comp, i) => comp === incomingConstraints[i])
  );
}

/**
 * Resolve a declaration against the registry without changing it.
 *
 * @param name - Registry key; any string is accepted, it is not validated.
 * @param rawFields - Field defaults as passed by the caller; validated here.
 * @param constraints - Components a relation's target must have, copied onto the descriptor;
 *   omitted for a plain component.
 * @returns The registered descriptor when `name` already has one of the same shape, otherwise a new
 *   descriptor the caller registers.
 * @throws If `name` is registered with a different shape.
 * @throws Whatever {@link validateFields} throws for a malformed `rawFields`.
 * @throws Whatever {@link descriptorFromDefaults} throws for an unsupported default.
 */
function resolveDescriptor(
  name: string,
  rawFields: unknown,
  constraints?: readonly ComponentDescriptor[],
): Record<string, unknown> {
  const incoming = descriptorFromDefaults(name, validateFields(name, rawFields));
  if (constraints !== undefined) {
    incoming["isRelation"] = true;
    incoming["constraints"] = [...constraints];
  }

  const existing = seenNames.get(name);
  if (existing === undefined) {
    return incoming;
  }

  const shapesEqual =
    SHAPE_ARRAY_KEYS.every((key) => structurallyEqual(existing[key], incoming[key])) &&
    constraintsMatch(existing, incoming);
  if (!shapesEqual) {
    throw new Error(`component shape conflict: ${name}`);
  }
  return existing;
}

/**
 * Shared descriptor-construction path for component() and relation().
 *
 * @param name - Registry key; any string is accepted, it is not validated.
 * @param rawFields - Field defaults as passed by the caller.
 * @param constraints - Components a relation's target must have; omitted for a plain component.
 * @returns The registered descriptor for `name`: the existing one on an equal-shape
 *   re-declaration, otherwise the newly built one, registered before it is returned.
 * @throws Whatever {@link resolveDescriptor} throws for an invalid or conflicting declaration.
 */
export function createDescriptor(
  name: string,
  rawFields: unknown,
  constraints?: readonly ComponentDescriptor[],
): Record<string, unknown> {
  const descriptor = resolveDescriptor(name, rawFields, constraints);
  seenNames.set(name, descriptor);
  return descriptor;
}

/**
 * Register a tag: a zero-field component used as a marker.
 *
 * @typeParam N - Literal component name.
 * @param name - Registry key, unique per process; the same name declared from several modules
 *   yields one shared descriptor.
 * @returns The registered tag descriptor, shared by every caller that declares this name.
 * @throws If `name` is already registered with a different shape (fields or relation metadata).
 */
export function component<N extends string>(name: N): Tag<N>;
/**
 * Register a component from a name and its field defaults.
 *
 * @typeParam N - Literal component name.
 * @typeParam T - Declared defaults; each value type is mapped through {@link InferFieldValue}.
 * @param name - Registry key, unique per process; the same name declared from several modules
 *   yields one shared descriptor.
 * @param fields - Default per field: a scalar, `ref()`, or a width marker. Names must be ASCII
 *   identifiers; declaration order does not matter, fields are sorted by UTF-16 code unit. An
 *   empty object declares a tag.
 * @returns The registered descriptor with one typed field descriptor per field, shared by every
 *   caller that declares this name.
 * @throws If `fields` is not a plain object.
 * @throws If a field name is not an ASCII identifier, is an own property name of `Object.prototype`
 *   (`constructor`, `toString`, `__proto__` and the rest), or starts with `__ecstatic_`.
 * @throws If a default is an object or array that neither `ref()` nor a width constructor made.
 * @throws If `name` is already registered with a different shape.
 */
export function component<N extends string, T extends Record<string, FieldDefault>>(
  name: N,
  fields: T,
): keyof T extends never ? Tag<N> : Component<N, { [K in keyof T]: InferFieldValue<T[K]> }>;
export function component(name: string, fields?: Record<string, unknown>): unknown {
  return createDescriptor(name, fields ?? {});
}

/**
 * Register multiple component types from a single name-keyed declaration object.
 *
 * Validation is atomic: every entry is checked before any new name is registered, so a throw
 * leaves the registry untouched.
 *
 * @typeParam T - Declaration object; keys become component names, values their field defaults.
 * @param defs - Name to field defaults. An empty defaults object declares a tag.
 * @returns A fresh object with the same keys mapping to registered descriptors; a name already
 *   registered with equal shape maps to the existing descriptor rather than a new one.
 * @throws If an entry's defaults are not a plain object.
 * @throws If any field name is not an ASCII identifier, is an own property name of
 *   `Object.prototype` (`constructor`, `toString`, `__proto__` and the rest), or starts with
 *   `__ecstatic_`.
 * @throws If any default is an object or array that neither `ref()` nor a width constructor made.
 * @throws If any name is already registered with a different shape.
 */
export function components<T extends Record<string, Record<string, FieldDefault>>>(
  defs: T,
): {
  [K in keyof T]: keyof T[K] extends never
    ? Tag<K & string>
    : Component<K & string, { [F in keyof T[K]]: InferFieldValue<T[K][F]> }>;
};
export function components(defs: Record<string, Record<string, unknown>>): unknown {
  // Every declaration is resolved before any name is registered, so a throw registers nothing.
  const descriptors = Object.entries(defs).map(
    ([name, fields]) => [name, resolveDescriptor(name, fields)] as const,
  );
  for (const [name, descriptor] of descriptors) {
    seenNames.set(name, descriptor);
  }
  return Object.fromEntries(descriptors);
}

/**
 * Duck-type predicate for ComponentDescriptor.
 *
 * @param value - Any value, typically an unknown argument at a public API boundary.
 * @returns Whether `value` is a plain object with the name, fields, default-values, and
 *   reference-flags keys. Array element types are not checked, and the optional
 *   `__ecstatic_column_ctor` is not required.
 */
export function isComponentDescriptor(value: unknown): value is ComponentDescriptor {
  if (!isPlainObject(value)) {
    return false;
  }

  return (
    typeof value["__ecstatic_name"] === "string" &&
    Array.isArray(value["__ecstatic_fields"]) &&
    Array.isArray(value["__ecstatic_default_values"]) &&
    Array.isArray(value["__ecstatic_is_reference"])
  );
}

/**
 * Duck-type predicate for FieldDescriptor.
 *
 * @param value - Any value, typically an accessor or query argument that may be a field or a
 *   whole component.
 * @returns Whether `value` is a plain object whose `__ecstatic_component` passes
 *   {@link isComponentDescriptor} and whose `__ecstatic_field` is a string. The field is not
 *   checked against that component's field list.
 */
export function isFieldDescriptor(value: unknown): value is FieldDescriptor {
  if (!isPlainObject(value)) {
    return false;
  }

  return (
    isComponentDescriptor(value["__ecstatic_component"]) &&
    typeof value["__ecstatic_field"] === "string"
  );
}

// ---------------------------------------------------------------------------
// Type definitions
// ---------------------------------------------------------------------------

/** Runtime descriptor produced by component() / components(). */
export interface ComponentDescriptor {
  readonly __ecstatic_name: string;
  readonly __ecstatic_fields: string[];
  readonly __ecstatic_defaults: Record<string, unknown>;
  readonly __ecstatic_default_values: unknown[];
  readonly __ecstatic_is_reference: (boolean | undefined)[];
  readonly __ecstatic_component_key: string;
  readonly __ecstatic_column_ctor?: (NumericColumnCtor | undefined)[];
}

/** A single component field. The phantom V carries the field's value type. */
export interface FieldDescriptor<V = unknown> {
  readonly __ecstatic_component: ComponentDescriptor;
  readonly __ecstatic_field: string;
  readonly __ecstatic_field_type?: V;
}

/** Covariant in T so RefMarker<Specific> extends RefMarker<General>. */
export interface RefMarker<out T = unknown> extends ComponentDescriptor {
  readonly __ecstatic_ref_marker?: T;
}

/** Allowed field default values: scalars, ref markers, and width markers. */
export type FieldDefault = number | string | boolean | RefMarker | WidthMarker;

/**
 * Map a declared field default to the field's value type (literals widened).
 *
 * A branded number, such as an `EntityId`, keeps its type: it is a `number` with members of its
 * own, which a numeric literal never has.
 *
 * Public signatures apply this field-by-field with an inline mapped type
 * instead of a named `InferFields<T>` alias: TypeScript preserves alias names
 * in hover display, so a named alias would surface as `InferFields<{...}>` in
 * every editor tooltip instead of the resolved `{ x: number; y: number }`.
 */
export type InferFieldValue<D> =
  D extends RefMarker<infer R>
    ? R | undefined
    : D extends WidthMarker
      ? number
      : D extends boolean
        ? boolean
        : D extends number
          ? keyof D extends keyof number
            ? number
            : D
          : D extends string
            ? string
            : D;

/**
 * Fields value record of a component. Falls back to `Record<string, unknown>`
 * for untyped `ComponentDescriptor` values (internal code paths).
 */
export type ComponentFields<C> = C extends {
  readonly __ecstatic_component_meta?: { name: string; fields: infer F extends object };
}
  ? F
  : Record<string, unknown>;

/** Literal name of a component (plain `string` for untyped descriptors). */
export type ComponentName<C> = C extends { readonly __ecstatic_name: infer N extends string }
  ? N
  : string;

/**
 * A declared component: the runtime descriptor plus one typed field
 * descriptor per field. T holds field *value* types (refs already
 * unwrapped to `R | undefined`, width-marked fields as `number`).
 */
export type Component<
  N extends string = string,
  T extends object = object,
> = ComponentDescriptor & {
  readonly __ecstatic_name: N;
  readonly __ecstatic_descriptor_brand: true;
  readonly __ecstatic_component_meta?: { name: N; fields: T };
} & {
  readonly [K in keyof T]: FieldDescriptor<T[K]>;
};

/** A declared zero-field component (marker). */
export type Tag<N extends string = string> = ComponentDescriptor & {
  readonly __ecstatic_name: N;
  readonly __ecstatic_descriptor_brand: true;
  readonly __ecstatic_component_meta?: { name: N; fields: Record<string, never> };
};
