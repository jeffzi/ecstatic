/**
 * Runtime shape guard for optimizer-generated code: checks that a storage's archetype still has the
 * shape the optimizer compiled a call site against.
 */

import type { ArchetypeDescriptor } from "./archetype.js";
import type { ComponentDescriptor } from "./component.js";
import { getRelationMeta } from "./relation.js";
import type { Storage } from "./world.js";

/**
 * Shape key of each storage already checked. An archetype never changes shape after creation, so a
 * storage's key is computed once and a warm call is one lookup and one string comparison.
 */
const shapeKeys = new WeakMap<object, string>();

/**
 * Shape key of each component descriptor already checked. A descriptor never changes shape after
 * creation, so its key is computed once and a warm call builds no string.
 */
const componentShapeKeys = new WeakMap<ComponentDescriptor, string>();

/**
 * Column kind code of one field default.
 *
 * @param defaultValue - A normalized default from `__ecstatic_default_values`: a width marker is
 *   already unwrapped to its number and a `ref()` field holds `undefined`.
 * @returns `b` for a boolean, `n` for a number, `p` for anything stored in a plain array.
 */
function fieldKindCode(defaultValue: unknown): string {
  if (typeof defaultValue === "boolean") return "b";
  if (typeof defaultValue === "number") return "n";
  return "p";
}

/**
 * Shape key of one component.
 *
 * @param comp - Component or relation descriptor; its `__ecstatic_fields` are already in UTF-16
 *   code unit order, and a relation's `target` column is not among them.
 * @returns `c` (or `r` for a relation), the length-prefixed name, then `{…}` holding each field as
 *   `<length>:<name>=<kind>`.
 */
function componentShapeKey(comp: ComponentDescriptor): string {
  const defaults = comp.__ecstatic_default_values;
  const fields = comp.__ecstatic_fields.map(
    (name, i) => `${name.length}:${name}=${fieldKindCode(defaults[i])}`,
  );
  const marker = getRelationMeta(comp) === undefined ? "c" : "r";
  return `${marker}${comp.__ecstatic_component_key}{${fields.join(",")}}`;
}

/**
 * Shape key of an archetype. The format is a contract: the build-time optimizer computes the same
 * key for a call site, byte for byte, so any change here must change there too.
 *
 * @param arch - Archetype whose component lists are keyed.
 * @returns The required components' keys, `|`, then the optional components' keys, each list in
 *   declaration order.
 */
function archetypeShapeKey(arch: ArchetypeDescriptor): string {
  let key = "";
  for (const comp of arch.components) key += componentShapeKey(comp);
  key += "|";
  for (const comp of arch.optionals) key += componentShapeKey(comp);
  return key;
}

/**
 * Reads the archetype a storage-like object carries.
 *
 * @param storage - Untrusted object the call site reads as a storage.
 * @returns Its `archetype` metadata, or `undefined` when it carries none or carries a value
 *   lacking the lists the guards read.
 */
function archetypeOf(storage: object): ArchetypeDescriptor | undefined {
  const meta: { readonly archetype?: unknown } = storage;
  return isArchetypeShaped(meta.archetype) ? meta.archetype : undefined;
}

/**
 * Whether an untrusted value holds the archetype lists the guards read. Checked by structure, not
 * by identity, so a descriptor from another copy of the runtime still passes.
 *
 * @param value - The value a storage carries as its archetype.
 * @returns Whether it has `components` and `optionals` arrays and a `componentLookup` set.
 */
function isArchetypeShaped(value: unknown): value is ArchetypeDescriptor {
  return (
    typeof value === "object" &&
    value !== null &&
    "components" in value &&
    Array.isArray(value.components) &&
    "optionals" in value &&
    Array.isArray(value.optionals) &&
    "componentLookup" in value &&
    value.componentLookup instanceof Set
  );
}

/**
 * Error for a value handed to the guard that carries no archetype.
 *
 * @param key - Shape key the call site expected.
 * @returns The error naming `key` and the missing archetype.
 */
function noArchetypeError(key: string): Error {
  return new Error(`ecstatic: shape guard expected ${key}, got a value with no archetype`);
}

/**
 * Check that a storage's archetype has the shape an optimized call site was compiled against.
 *
 * Always checks: it has no `NDEBUG` gate, and must not gain one; the caller decides whether to
 * invoke it.
 *
 * The input is untrusted: generated code passes whatever value the call site holds, and a cast in
 * user code can make that value anything, `null` and `undefined` included.
 *
 * @param storage - Value the call site reads as a storage; only its `archetype` metadata is
 *   consulted.
 * @param key - Shape key the optimizer computed for the site.
 * @throws Error naming the expected and the actual shape when they differ.
 * @throws Error naming the expected shape when `storage` carries no archetype.
 */
export function assertShape(storage: unknown, key: string): void {
  if (typeof storage !== "object" || storage === null) throw noArchetypeError(key);
  let actual = shapeKeys.get(storage);
  if (actual === undefined) {
    const arch = archetypeOf(storage);
    if (arch === undefined) throw noArchetypeError(key);
    actual = archetypeShapeKey(arch);
    shapeKeys.set(storage, actual);
  }
  if (actual !== key) {
    throw new Error(`ecstatic: shape guard expected ${key}, got ${actual}`);
  }
}

/**
 * Check that a storage's archetype holds, or lacks, a component an optimized call site's filter
 * was resolved against at build time.
 *
 * Always checks: it has no `NDEBUG` gate, and must not gain one; the caller decides whether to
 * invoke it.
 *
 * Membership is by descriptor identity: a different descriptor that shares the component's name
 * is not held.
 *
 * @param storage - Storage that has passed {@link assertShape}, which rejects a value with no
 *   archetype.
 * @param component - Component the build resolved the filter against.
 * @param expectPresent - Whether the build expected `component` in the storage's archetype.
 * @throws Error naming `component` and the expected presence when the archetype disagrees.
 */
export function assertFilterMember(
  storage: Storage,
  component: ComponentDescriptor,
  expectPresent: boolean,
): void {
  if (storage.componentLookup.has(component) !== expectPresent) {
    throw new Error(
      `ecstatic: filter guard expected ${component.__ecstatic_name} ${expectPresent ? "present" : "absent"} in the storage's archetype`,
    );
  }
}

/**
 * Check that a storage's component has the shape an optimized call site was compiled against.
 *
 * Always checks: it has no `NDEBUG` gate, and must not gain one; the caller decides whether to
 * invoke it.
 *
 * A storage that holds no component of that name passes: an absent component is not an error.
 *
 * @param storage - Storage whose required and optional components are consulted.
 * @param name - Component name to look up.
 * @param key - Shape key the optimizer computed for the component.
 * @throws Error naming the expected and the actual component shape when they differ.
 */
export function assertComponentShape(storage: Storage, name: string, key: string): void {
  const comp = storage.componentByName.get(name);
  if (comp === undefined) return;
  let actual = componentShapeKeys.get(comp);
  if (actual === undefined) {
    actual = componentShapeKey(comp);
    componentShapeKeys.set(comp, actual);
  }
  if (actual !== key) {
    throw new Error(`ecstatic: component guard expected ${key}, got ${actual}`);
  }
}

/**
 * Whether a storage holds exactly this component descriptor under a name.
 *
 * Compares by identity, so a same-named descriptor from another copy of the package does not match.
 * It has no `NDEBUG` gate; the caller decides whether to invoke it.
 *
 * @param storage - Storage whose required and optional components are consulted.
 * @param name - Component name to look up.
 * @param component - Descriptor the call site holds for `name`.
 * @returns `true` when the storage's descriptor for `name` is `component` itself; `false` when it
 *   is another descriptor or the storage has no component of that name.
 */
export function isStorageComponent(
  storage: Storage,
  name: string,
  component: ComponentDescriptor,
): boolean {
  return storage.componentByName.get(name) === component;
}
