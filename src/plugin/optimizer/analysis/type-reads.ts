/**
 * Whether reading a value of a static type can run user code: a getter, a conversion through
 * `toString` or `valueOf`, or a container's iteration. A declared property is safe to read only
 * as data, and an undeclared one only on a type that holds elements, such as an array or a string.
 */

import type { Expression } from "typescript/ast";

import {
  apparentType,
  baseConstraint,
  type Checker,
  type CheckerSymbol,
  declarationsOf,
  globalType,
  hasCallSignatures,
  indexValueTypes,
  intersectionMembers,
  isArrayOrTuple,
  nodeFileName,
  propertiesOfType,
  propertyOfType,
  rootSymbols,
  type Type,
  typeOfSymbol,
  typeSymbol,
  unionMembers,
} from "../compiler.js";
import {
  hasDeclaration,
  isAccessorSymbol,
  isAnonymousObjectSymbol,
  isAnyOrUnknown,
  isDescriptorField,
  isNullishOrVoid,
  isNumericType,
  isObjectLiteralSymbol,
  isOpenType,
  isPrimitiveOrNever,
  symbolName,
  typeId,
} from "./checker-fields.js";

/**
 * The members of a union or intersection.
 *
 * @param type - The type to split.
 * @returns The members, or undefined when `type` is neither.
 * @throws When the compiler process has exited.
 */
async function constituents(type: Type): Promise<readonly Type[] | undefined> {
  return (await unionMembers(type)) ?? (await intersectionMembers(type));
}

/**
 * Whether `test` holds for some member of a list, tested concurrently.
 *
 * @param members - The members to test.
 * @param test - The test.
 * @returns Whether any member passes.
 * @throws Whatever `test` throws, the compiler process having exited included.
 */
async function someMember(
  members: readonly Type[],
  test: (member: Type) => Promise<boolean>,
): Promise<boolean> {
  return (await Promise.all(members.map(test))).some(Boolean);
}

/**
 * Whether `test` holds for every member of a list, tested concurrently.
 *
 * @param members - The members to test.
 * @param test - The test.
 * @returns Whether every member passes.
 * @throws Whatever `test` throws, the compiler process having exited included.
 */
async function everyMember(
  members: readonly Type[],
  test: (member: Type) => Promise<boolean>,
): Promise<boolean> {
  return (await Promise.all(members.map(test))).every(Boolean);
}

/**
 * Whether every value of a type is a primitive: a union of primitive types, or an intersection
 * with one, such as a branded number.
 *
 * @param type - The type to test.
 * @returns Whether the type holds only primitives.
 * @throws When the compiler process has exited.
 */
export async function isPrimitiveType(type: Type): Promise<boolean> {
  const union = await unionMembers(type);
  if (union !== undefined) return await everyMember(union, isPrimitiveType);
  const intersection = await intersectionMembers(type);
  if (intersection !== undefined) return await someMember(intersection, isPrimitiveType);
  return isPrimitiveOrNever(type);
}

/**
 * Whether a type can hold a number or a bigint: a union or intersection with such a member does,
 * and so can `any`, `unknown`, and a type that depends on a type parameter.
 *
 * @param type - The type to test.
 * @returns Whether some value of the type can be numeric.
 * @throws When the compiler process has exited.
 */
export async function admitsNumeric(type: Type): Promise<boolean> {
  const members = await constituents(type);
  if (members !== undefined) return await someMember(members, admitsNumeric);
  return isAnyOrUnknown(type) || isNumericType(type) || isOpenType(type);
}

/**
 * Whether a type holds only `null` and `undefined`.
 *
 * @param type - The type to test.
 * @returns Whether every value of the type is nullish.
 * @throws When the compiler process has exited.
 */
export async function isNullishType(type: Type): Promise<boolean> {
  const union = await unionMembers(type);
  if (union !== undefined) return await everyMember(union, isNullishType);
  return isNullishOrVoid(type);
}

/** The global types whose elements a read by index takes from a buffer. */
const TYPED_ARRAYS: ReadonlySet<string> = new Set([
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);

/**
 * The name of the global type that a type is an instance of.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The type to name.
 * @returns The name, or undefined when no global type declares `type`.
 * @throws When the compiler process has exited.
 */
async function globalTypeName(checker: Checker, type: Type): Promise<string | undefined> {
  const symbol = await typeSymbol(type);
  if (symbol === undefined) return undefined;
  const name = symbolName(symbol);
  return (await globalType(checker, name)) === symbol ? name : undefined;
}

/**
 * Whether the values an index signature of a type answers for are elements the engine holds, which
 * no getter can stand in for: those of an array, a tuple, a typed array, or a string. The other
 * primitives hold none and answer `undefined`.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The receiver's type; not a union.
 * @returns Whether a read the type declares no property for runs no user code.
 * @throws When the compiler process has exited.
 */
async function holdsElements(checker: Checker, type: Type): Promise<boolean> {
  const [primitive, array, name] = await Promise.all([
    isPrimitiveType(type),
    isArrayOrTuple(checker, type),
    globalTypeName(checker, type),
  ]);
  return primitive || array || (name !== undefined && TYPED_ARRAYS.has(name));
}

/**
 * Whether a property is declared as data. One that a mapped type gives, such as `Readonly`, `Pick`,
 * or the result of `Object.freeze`, is what it copies: the mapped property itself is never an
 * accessor, even where the value holds one. An `in` test gives a type a property that nothing
 * declares, typed `unknown`: it says that the value holds the property, not how.
 *
 * @param checker - Checker that produced `property`.
 * @param property - The property to test.
 * @returns Whether the property is declared, and by no accessor.
 * @throws When the compiler process has exited.
 */
async function isDataProperty(checker: Checker, property: CheckerSymbol): Promise<boolean> {
  const roots = await rootSymbols(checker, property);
  if (roots.some(isAccessorSymbol)) return false;
  return roots.some(hasDeclaration) || !isAnyOrUnknown(await typeOfSymbol(checker, property));
}

/**
 * Whether a type says what its values hold. One with an index signature leaves out the properties
 * the signature answers for, and `object`, `{}`, and `Object` leave out everything. A function holds
 * no property of its own, and neither does an empty literal the argument itself evaluates; a
 * variable of an empty literal's type can hold any object by then.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The type to test; not a union.
 * @param properties - The properties `type` declares.
 * @param argument - The op argument the value is read from; undefined for another read.
 * @returns Whether a value of the type holds only the properties it declares.
 * @throws When the compiler process has exited.
 */
async function declaresContents(
  checker: Checker,
  type: Type,
  properties: readonly CheckerSymbol[],
  argument: Expression | undefined,
): Promise<boolean> {
  const [indexed, name] = await Promise.all([
    indexValueTypes(checker, type),
    globalTypeName(checker, type),
  ]);
  if (indexed.length > 0 || name === "Object") return false;
  if (properties.length > 0) return true;
  if (await hasCallSignatures(checker, type)) return true;
  return argument !== undefined && (await isLiteralWithin(await typeSymbol(type), argument));
}

/**
 * Whether a type is that of an object literal written inside an expression.
 *
 * @param symbol - The type's symbol; undefined for a type no declaration names.
 * @param expression - The expression to look in.
 * @returns Whether the literal is the expression or a part of it.
 * @throws When the literal's source file is no longer available, or the compiler process has
 *   exited.
 */
async function isLiteralWithin(
  symbol: CheckerSymbol | undefined,
  expression: Expression,
): Promise<boolean> {
  if (!isObjectLiteralSymbol(symbol)) return false;
  return (await declarationsOf(symbol)).some(
    (literal) =>
      nodeFileName(literal) === nodeFileName(expression) &&
      literal.pos >= expression.pos &&
      literal.end <= expression.end,
  );
}

/**
 * The properties of a type whose every property, known or not, is declared as data, so that reading
 * any of them runs no user code.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The receiver's type; not a union.
 * @param argument - The op argument the receiver is read from; undefined for another read.
 * @returns The properties, or undefined when some read can run user code.
 * @throws When the compiler process has exited.
 */
async function dataProperties(
  checker: Checker,
  type: Type,
  argument?: Expression,
): Promise<readonly CheckerSymbol[] | undefined> {
  const exposed = await apparentType(checker, type);
  const properties = await propertiesOfType(checker, exposed);
  const [data, elements, declared] = await Promise.all([
    Promise.all(properties.map(async (property) => await isDataProperty(checker, property))),
    holdsElements(checker, type),
    declaresContents(checker, exposed, properties, argument),
  ]);
  return data.every(Boolean) && (elements || declared) ? properties : undefined;
}

/**
 * Whether a test holds for every type a value can have: each member of a union, and the constraint
 * of a type that depends on a type parameter. `any`, `unknown`, and a type parameter without a
 * constraint say nothing about the value, so they fail.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The value's type.
 * @param test - The test for a type that is none of these.
 * @returns Whether every type passes.
 * @throws When the compiler process has exited.
 */
async function everyValue(
  checker: Checker,
  type: Type,
  test: (type: Type) => Promise<boolean>,
): Promise<boolean> {
  const bound = isOpenType(type) ? await baseConstraint(checker, type) : type;
  if (bound === undefined || isAnyOrUnknown(bound)) return false;
  const union = await unionMembers(bound);
  if (union === undefined) return await test(bound);
  return await everyMember(union, async (member) => await everyValue(checker, member, test));
}

/**
 * Whether reading or writing property `name` of a value of a type can run user code: the type
 * neither declares the property as data nor, declaring no such property, holds elements.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The receiver's type.
 * @param name - The property name.
 * @returns Whether the access can run user code.
 * @throws When the compiler process has exited.
 */
export async function typeReadRuns(checker: Checker, type: Type, name: string): Promise<boolean> {
  return !(await everyValue(checker, type, async (value) => {
    const property = await propertyOfType(checker, await apparentType(checker, value), name);
    return property === undefined
      ? await holdsElements(checker, value)
      : await isDataProperty(checker, property);
  }));
}

/**
 * Whether reading some property of a value of a type can run user code: a property the type
 * declares is not data, or the type does not say what else its values hold.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The receiver's type.
 * @returns Whether some read can run user code.
 * @throws When the compiler process has exited.
 */
export async function anyReadRuns(checker: Checker, type: Type): Promise<boolean> {
  return !(await everyValue(
    checker,
    type,
    async (value) => (await dataProperties(checker, value)) !== undefined,
  ));
}

/**
 * Whether a type declares every property as data and `test` holds for each, tested concurrently.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The object type whose properties are walked; not a union.
 * @param argument - The op argument the value is read from.
 * @param test - The walk applied to a property's type, given the property too.
 * @returns Whether every property is data and passes.
 * @throws When the compiler process has exited.
 */
async function dataPropertiesPass(
  checker: Checker,
  type: Type,
  argument: Expression,
  test: (propertyType: Type, property: CheckerSymbol) => Promise<boolean>,
): Promise<boolean> {
  const properties = await dataProperties(checker, type, argument);
  if (properties === undefined) return false;
  const safe = await Promise.all(
    properties.map(async (property) => test(await typeOfSymbol(checker, property), property)),
  );
  return safe.every(Boolean);
}

/**
 * Whether an ecstatic op that reads the properties of a value of a type, to `depth` levels, runs no
 * user code: every property it reads is declared as data, and none of the values it ends on, which
 * it can convert, is typed `any` or `unknown`.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The argument's type.
 * @param argument - The argument.
 * @param depth - How many levels of properties are read; at 0 the op reads nothing.
 * @returns Whether the reads run no user code.
 * @throws When the compiler process has exited.
 */
export async function dataOnly(
  checker: Checker,
  type: Type,
  argument: Expression,
  depth: number,
): Promise<boolean> {
  return depth === 0 || (await readsData(checker, type, argument, depth));
}

/**
 * Whether reading a value of a type, and its properties to `depth` levels, runs no user code. Of an
 * array, a tuple, or a typed array, an op reads the elements.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The value's type.
 * @param argument - The op argument the value is read from.
 * @param depth - How many levels of properties are read below the value.
 * @returns Whether the reads run no user code.
 * @throws When the compiler process has exited.
 */
async function readsData(
  checker: Checker,
  type: Type,
  argument: Expression,
  depth: number,
): Promise<boolean> {
  return await everyValue(checker, type, async (value) => {
    if (depth === 0) return true;
    const below = async (held: Type): Promise<boolean> =>
      await readsData(checker, held, argument, depth - 1);
    return (await holdsElements(checker, value))
      ? await everyMember(await indexValueTypes(checker, value), below)
      : await dataPropertiesPass(
          checker,
          value,
          argument,
          // A descriptor's own fields hold plain data whatever their types say.
          async (held, property) => isDescriptorField(property) || (await below(held)),
        );
  });
}

/**
 * Whether `setResource`'s deep clone of a value of a type runs no user code: every value it
 * reaches is a primitive, a function, which the clone keeps by reference, or a plain object whose
 * properties are declared as data. An array, a tuple, a `Map` or `Set`, a `Date`, and any other
 * class instance or named object type are hazards: the clone iterates the containers, and a named
 * type may be implemented by a class whose methods it calls.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The value's type.
 * @param argument - The op argument the value is read from.
 * @param seen - The IDs of the object types already walked on this path, so a recursive type ends
 *   the walk.
 * @returns Whether the clone runs no user code.
 * @throws When the compiler process has exited.
 */
export async function cloneSafe(
  checker: Checker,
  type: Type,
  argument: Expression,
  seen: ReadonlySet<number>,
): Promise<boolean> {
  return await everyValue(checker, type, async (value) => {
    if (seen.has(typeId(value)) || (await isPrimitiveType(value))) return true;
    if (await hasCallSignatures(checker, value)) return true;
    if (!(await isPlainObject(value))) return false;
    const walked = new Set([...seen, typeId(value)]);
    return await dataPropertiesPass(
      checker,
      value,
      argument,
      async (propertyType) => await cloneSafe(checker, propertyType, argument, walked),
    );
  });
}

/**
 * Whether no class or interface names a type, or any member of it when it is an intersection.
 *
 * @param type - The type to test; not a union.
 * @returns Whether the type is unnamed.
 * @throws When the compiler process has exited.
 */
async function isPlainObject(type: Type): Promise<boolean> {
  const members = await intersectionMembers(type);
  if (members !== undefined) return await everyMember(members, isPlainObject);
  return isAnonymousObjectSymbol(await typeSymbol(type));
}
