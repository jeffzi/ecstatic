/**
 * Reads of the fields a symbol or type carries once the compiler process has sent it: its name,
 * ID, flags, and literal value. None of them makes a call into the process.
 */

import {
  type CheckerSymbol,
  isStringLiteralType,
  SymbolFlags,
  type Type,
  TypeFlags,
} from "../compiler.js";

/**
 * The display name of `symbol`.
 *
 * @param symbol - Symbol to name.
 * @returns Its name without escaping.
 */
export function symbolName(symbol: CheckerSymbol): string {
  return symbol.name;
}

/** How the compiler API spells the name of a property keyed by a unique symbol: `__@iterator@12`. */
const SYMBOL_KEY_PREFIX = "__@";

/**
 * Whether `symbol` is a property keyed by a symbol value, such as `[Symbol.iterator]`, rather than
 * by a name. Such a key has no string the runtime could enumerate.
 *
 * @param symbol - Property to test.
 * @returns Whether its key is a symbol.
 */
export function isSymbolKeyed(symbol: CheckerSymbol): boolean {
  return symbol.name.startsWith(SYMBOL_KEY_PREFIX);
}

/** What the name of every field that the runtime gives a descriptor starts with. */
const DESCRIPTOR_FIELD_PREFIX = "__ecstatic_";

/**
 * Whether `symbol`'s name has the prefix of the fields the runtime gives a component, relation, or
 * field descriptor. `component()` and `relation()` refuse it in a field's name; `resource()` allows
 * it.
 *
 * @param symbol - Property to test.
 * @returns Whether its name has the prefix.
 */
export function isDescriptorField(symbol: CheckerSymbol): boolean {
  return symbol.name.startsWith(DESCRIPTOR_FIELD_PREFIX);
}

/**
 * Whether `symbol` is a get or set accessor.
 *
 * @param symbol - Symbol to inspect; undefined is no accessor.
 * @returns Whether `symbol` is an accessor.
 */
export function isAccessorSymbol(symbol: CheckerSymbol | undefined): boolean {
  return symbol !== undefined && (symbol.flags & SymbolFlags.Accessor) !== 0;
}

/**
 * Whether `symbol` is an optional property, which a value of the type can lack.
 *
 * @param symbol - Property to test.
 * @returns Whether `symbol` is optional.
 */
export function isOptionalSymbol(symbol: CheckerSymbol): boolean {
  return (symbol.flags & SymbolFlags.Optional) !== 0;
}

/**
 * Whether `symbol`, a type's symbol, names an object literal, a type literal, or no declaration at
 * all: an object type with no class or interface behind it.
 *
 * @param symbol - The type's symbol; undefined for a type no declaration names.
 * @returns Whether the type is anonymous.
 */
export function isAnonymousObjectSymbol(symbol: CheckerSymbol | undefined): boolean {
  return (
    symbol === undefined ||
    (symbol.flags & (SymbolFlags.ObjectLiteral | SymbolFlags.TypeLiteral)) !== 0
  );
}

/**
 * Whether `symbol`, a type's symbol, names an object literal expression.
 *
 * @param symbol - The type's symbol; undefined for a type no declaration names.
 * @returns Whether the type is an object literal's.
 */
export function isObjectLiteralSymbol(symbol: CheckerSymbol | undefined): boolean {
  return symbol !== undefined && (symbol.flags & SymbolFlags.ObjectLiteral) !== 0;
}

/**
 * Whether a declaration backs `symbol`. None backs a property that a mapped type makes from a
 * literal key, or that an `in` test gives a type.
 *
 * @param symbol - The symbol to test.
 * @returns Whether it has a declaration.
 */
export function hasDeclaration(symbol: CheckerSymbol): boolean {
  return symbol.declarations.length > 0;
}

/**
 * Whether a symbol is a module or a namespace.
 *
 * @param symbol - The symbol; undefined when a name resolves to none.
 * @returns Whether it is one.
 */
export function isModule(symbol: CheckerSymbol | undefined): symbol is CheckerSymbol {
  return symbol !== undefined && (symbol.flags & SymbolFlags.ValueModule) !== 0;
}

/**
 * The identity of `type` within its program, the same for every object that stands for it.
 *
 * @param type - Type to identify.
 * @returns Its ID.
 */
export function typeId(type: Type): number {
  return type.id;
}

/**
 * Whether `type` is `any` or `unknown`.
 *
 * @param type - Type to test.
 * @returns Whether it is `any` or `unknown`.
 */
export function isAnyOrUnknown(type: Type): boolean {
  return (type.flags & TypeFlags.AnyOrUnknown) !== 0;
}

/**
 * Whether `type` is `boolean` or a boolean literal.
 *
 * @param type - Type to test.
 * @returns Whether it is boolean.
 */
export function isBooleanType(type: Type): boolean {
  return (type.flags & TypeFlags.BooleanLike) !== 0;
}

/**
 * Whether `type` is `number` or a number literal.
 *
 * @param type - Type to test.
 * @returns Whether it is a number.
 */
export function isNumberType(type: Type): boolean {
  return (type.flags & TypeFlags.NumberLike) !== 0;
}

/**
 * Whether `type` is a primitive, such as `number` or a string literal, or `never`.
 *
 * @param type - Type to test; a union or intersection tests as neither.
 * @returns Whether every value of `type` is a primitive.
 */
export function isPrimitiveOrNever(type: Type): boolean {
  return (type.flags & (TypeFlags.Primitive | TypeFlags.Never)) !== 0;
}

/**
 * Whether `type` is `number`, `bigint`, or a literal of one, the types a typed array holds.
 *
 * @param type - Type to test.
 * @returns Whether it is numeric.
 */
export function isNumericType(type: Type): boolean {
  return (type.flags & (TypeFlags.NumberLike | TypeFlags.BigIntLike)) !== 0;
}

/**
 * Whether `type` is `never`.
 *
 * @param type - Type to test.
 * @returns Whether no value has `type`.
 */
export function isNever(type: Type): boolean {
  return (type.flags & TypeFlags.Never) !== 0;
}

/**
 * Whether `type` is an object type. An index signature can still give it undeclared members.
 *
 * @param type - Type to test; a union, an intersection, or a type parameter tests as none.
 * @returns Whether `type` is an object type.
 */
export function isObjectType(type: Type): boolean {
  return (type.flags & TypeFlags.Object) !== 0;
}

/**
 * Whether what `type` stands for depends on a type parameter, as a type parameter itself and a
 * conditional type over one do.
 *
 * @param type - Type to test; a template literal type, always a string, tests as closed.
 * @returns Whether `type` is open.
 */
export function isOpenType(type: Type): boolean {
  return (type.flags & (TypeFlags.InstantiableNonPrimitive | TypeFlags.Index)) !== 0;
}

/**
 * Whether `type` is `null`, `undefined`, or `void`.
 *
 * @param type - Type to test; a union tests as none of them.
 * @returns Whether `type` holds only `null` or `undefined`.
 */
export function isNullishOrVoid(type: Type): boolean {
  return (type.flags & (TypeFlags.Nullable | TypeFlags.Void)) !== 0;
}

/**
 * The value of a single string literal type.
 *
 * @param type - Type to read; undefined has no value.
 * @returns The literal's value, or undefined for any other type, a union of literals included.
 */
export function stringLiteralValue(type: Type | undefined): string | undefined {
  return type !== undefined && isStringLiteralType(type) ? type.value : undefined;
}
