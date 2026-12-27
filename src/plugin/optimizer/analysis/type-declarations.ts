/**
 * What a static type declares, read with the files declaring it: a property, the component name a
 * descriptor pins, and the declarations of a symbol or type.
 */

import type { Expression } from "typescript/ast";

import {
  type Checker,
  type CheckerSymbol,
  declarationFileNames,
  propertyOfType,
  type Type,
  typeOfSymbol,
  typeSymbol,
} from "../compiler.js";
import { stringLiteralValue } from "./checker-fields.js";
import { consultedType } from "./consulted.js";
import type { PackageRoots } from "./roots.js";

/**
 * The component name a descriptor type pins: its `__ecstatic_name`, which must be a single string
 * literal.
 *
 * @param checker - Checker that produced `type`.
 * @param type - A component descriptor type.
 * @param files - The consulted declaration files, which the declarations of `__ecstatic_name` join.
 * @returns The name, or undefined when `type` does not pin one, as a union of names does not.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
export async function componentName(
  checker: Checker,
  type: Type,
  files: Set<string>,
): Promise<string | undefined> {
  return stringLiteralValue(await consultedProperty(checker, type, "__ecstatic_name", files));
}

/**
 * The component name the static type of an expression pins.
 *
 * @param checker - Checker of the program holding `expr`.
 * @param expr - The expression naming a component.
 * @param files - The consulted declaration files, which those {@link consultedType} and
 *   {@link componentName} read join.
 * @param roots - The package roots, which locate the ecstatic runtime.
 * @returns The name, or undefined when the type does not pin one.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
export async function pinnedComponentName(
  checker: Checker,
  expr: Expression,
  files: Set<string>,
  roots: PackageRoots,
): Promise<string | undefined> {
  return componentName(checker, await consultedType(checker, expr, files, roots), files);
}

/**
 * The type of a property, whose declarations are consulted.
 *
 * @param checker - Checker that produced `type`.
 * @param type - Type holding the property.
 * @param name - Property name.
 * @param files - The consulted declaration files, which the property's declarations join.
 * @returns The property's type, or undefined when `type` has no such property.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
export async function consultedProperty(
  checker: Checker,
  type: Type,
  name: string,
  files: Set<string>,
): Promise<Type | undefined> {
  const symbol = await propertyOfType(checker, type, name);
  if (symbol === undefined) return undefined;
  const [, propertyType] = await Promise.all([
    consultDeclarations(symbol, files),
    typeOfSymbol(checker, symbol),
  ]);
  return propertyType;
}

/**
 * Adds the files declaring a symbol to the consulted declaration files.
 *
 * @param symbol - The symbol; undefined when the type has none, which declares nothing.
 * @param files - The consulted declaration files, which the symbol's declaring files join.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
export async function consultDeclarations(
  symbol: CheckerSymbol | undefined,
  files: Set<string>,
): Promise<void> {
  for (const file of await declarationFileNames(symbol)) files.add(file);
}

/**
 * Adds the files declaring a type's symbol to the consulted declaration files.
 *
 * @param type - The type; one with no symbol, such as a primitive, declares nothing.
 * @param files - The consulted declaration files, which the files declaring the type's symbol join.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
export async function consultTypeDeclarations(type: Type, files: Set<string>): Promise<void> {
  await consultDeclarations(await typeSymbol(type), files);
}
