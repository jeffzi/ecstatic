/**
 * Content comparison shared by the component and resource registries.
 *
 * Idempotent registration compares a re-declaration against the registered one; declarations are
 * re-evaluated under hot module reload, so containers in defaults are fresh literals and must
 * compare by content rather than identity.
 */

/**
 * True for objects whose prototype is `Object.prototype` or `null` — i.e. records, not instances.
 *
 * @param v - Non-null object to classify; arrays and class instances fail the check.
 * @returns `true` when `v` is a plain record, which also narrows it to an indexable type.
 */
export function isPlainRecord(v: object): v is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * True for direct instances of `ctor`, not of its subclasses.
 *
 * @param v - Non-null object to classify.
 * @param ctor - Built-in container class to match.
 * @returns `true` when the prototype of `v` is exactly `ctor.prototype`, which also narrows `v`.
 */
export function isExactly<T extends object>(
  v: object,
  ctor: abstract new (...args: never[]) => T,
): v is T {
  return Object.getPrototypeOf(v) === ctor.prototype;
}

function arraysEqual(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!structurallyEqual(a[i], b[i])) return false;
  }
  return true;
}

function mapsEqual(a: Map<unknown, unknown>, b: Map<unknown, unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, val] of a) {
    if (!b.has(key) || !structurallyEqual(val, b.get(key))) return false;
  }
  return true;
}

function setsEqual(a: Set<unknown>, b: Set<unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const member of a) {
    if (!b.has(member)) return false;
  }
  return true;
}

function recordsEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !structurallyEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Type-dispatch comparison for two non-null objects. Falls through to identity for class
 * instances, those of container subclasses included: they fail every check here, so the identity
 * check at the top of `structurallyEqual` is their only match. Functions never get here; the
 * `typeof` guard there already rejects them.
 *
 * @param a - Left operand; a non-null object, since `structurallyEqual` has already ruled out primitives.
 * @param b - Right operand; a different container kind than `a` compares unequal without recursing.
 * @returns `true` when both are the same container kind with structurally equal contents.
 * @throws Whatever comparing the contents with `structurallyEqual` throws
 */
function objectsEqual(a: object, b: object): boolean {
  if (isExactly(a, Array)) return isExactly(b, Array) && arraysEqual(a, b);
  if (isExactly(a, Date)) return isExactly(b, Date) && Object.is(a.getTime(), b.getTime());
  if (isExactly(a, Map)) return isExactly(b, Map) && mapsEqual(a, b);
  if (isExactly(a, Set)) return isExactly(b, Set) && setsEqual(a, b);
  return isPlainRecord(a) && isPlainRecord(b) && recordsEqual(a, b);
}

/**
 * Mirrors `cloneUnknown`'s type dispatch for equality instead of copying.
 *
 * Primitives compare by value, records/arrays/`Date`/`Map`/`Set` compare by
 * content (recursing into record values, array elements and `Map` values), and
 * everything else — functions and class instances, those of container subclasses
 * included — compares by identity. `Map` keys and `Set` members match by
 * identity too.
 *
 * Registered defaults never contain themselves, so comparing a declaration against one always ends.
 *
 * @param a - Left operand, any value.
 * @param b - Right operand, any value.
 * @returns `true` when the two are equal under the dispatch above. `NaN` equals `NaN`, an invalid
 *   `Date` equals another, and `0` equals `-0`.
 * @throws If both values contain themselves and the recursion overflows the stack
 * @throws Whatever a getter on either value throws
 */
export function structurallyEqual(a: unknown, b: unknown): boolean {
  // `===` alone misses `NaN`; `Object.is` alone tells `0` from `-0`.
  if (a === b || Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  return objectsEqual(a, b);
}
