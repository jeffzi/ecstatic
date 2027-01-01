/** Every method of `T`, so a method added to an internal interface must be checked too. */
type MethodNames<T> = { readonly [K in keyof T]: true };

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function missingMethod(value: object, methods: object): string | undefined {
  return Object.keys(methods).find((name) => typeof Reflect.get(value, name) !== "function");
}

function holdsMethods<T>(value: unknown, methods: MethodNames<T>): value is T {
  return isObject(value) && missingMethod(value, methods) === undefined;
}

/**
 * Reads a member the compiler API keeps off its declared surface.
 *
 * @param owner - Object holding the member.
 * @param path - Dotted path from the API to the member, ending in the member's name.
 * @param methods - Every method the member must hold.
 * @returns The member.
 * @throws When the member or one of its methods is missing, as after a compiler API upgrade, naming
 *   the missing one by its path from the API.
 */
export function internalMember<T>(owner: object, path: string, methods: MethodNames<T>): T {
  const value: unknown = Reflect.get(owner, path.slice(path.lastIndexOf(".") + 1));
  if (holdsMethods(value, methods)) return value;
  const method = isObject(value) ? missingMethod(value, methods) : undefined;
  const missing = method === undefined ? path : `${path}.${method}`;
  throw new Error(`the compiler API no longer holds the ${missing} this optimizer relies on`);
}
