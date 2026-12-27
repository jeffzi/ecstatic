/**
 * Reads a `query` call's target argument: the components its static type pins, and whether its
 * syntax lets one file-level value stand in for it on every call.
 */

import type { Expression, Node } from "typescript/ast";
import {
  isArrayLiteralExpression,
  isClassDeclaration,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isSourceFile,
  isVariableDeclaration,
  isVariableStatement,
} from "typescript/ast/is";

import { type Checker, type CheckerSymbol, declarationsOf, resolveSymbol } from "../compiler.js";
import {
  componentKey,
  type QueryAxis,
  type QueryComponent,
  type QueryTarget,
  type TargetForm,
} from "../facts.js";
import type { NodeTable } from "../nodes.js";
import { declarationKind } from "../syntax.js";
import { literalElements } from "./filter.js";
import type { PackageRoots } from "./roots.js";
import { resolveTargetAxes, type TargetAxes } from "./shape.js";
import { isModule } from "./source-graph.js";
import { bindingOwner } from "./type-sources.js";

/** A `query` call's target argument, read, its node not yet registered. */
export interface QueryTargetReading {
  /** The components of the target; undefined when its type does not pin them. */
  readonly components: readonly QueryComponent[] | undefined;
  /** The declaration files the reading consulted, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
  /** Registers the target's node and gives the target's fact. */
  readonly register: () => QueryTarget;
}

/**
 * Reads a `query` call's target argument. Its components come from its static type, whatever the
 * expression; its form comes from its syntax and the declarations its elements resolve to.
 *
 * @param checker - Checker of the program holding `target`.
 * @param table - The file's node table, which the target's node joins on registration.
 * @param target - The call's target argument.
 * @param roots - The package roots, whose runtime files the reading consults but does not follow.
 * @returns The reading, with the declaration files it consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
export async function readQueryTarget(
  checker: Checker,
  table: NodeTable,
  target: Expression,
  roots: PackageRoots,
): Promise<QueryTargetReading> {
  const [{ axes, declarationFiles }, form] = await Promise.all([
    resolveTargetAxes(checker, target, roots),
    targetForm(checker, target),
  ]);
  const components = axes === undefined ? undefined : queryComponents(axes);
  return {
    components,
    declarationFiles,
    register: () => ({ node: table.register(target), form, components }),
  };
}

/**
 * Lists the components of a target's axes, the `all` axis first. A component named more than once is
 * listed once, under `all` when that axis names it.
 *
 * @param axes - The components of each axis.
 * @returns The components, or undefined when a view key would not say what it reads: two different
 *   components share a name, or an `any` component is named after an `Object.prototype` member,
 *   which the runtime view of a storage without the component inherits.
 */
function queryComponents(axes: TargetAxes): QueryComponent[] | undefined {
  if (axes.any.some(({ name }) => Object.hasOwn(Object.prototype, name))) return undefined;
  const byName = new Map<string, QueryComponent>();
  const order: readonly QueryAxis[] = ["all", "any"];
  const named = order.flatMap((axis) => axes[axis].map((read) => ({ ...read, axis })));
  for (const component of named) {
    const listed = byName.get(component.name);
    if (listed === undefined) byName.set(component.name, component);
    else if (componentKey(listed) !== componentKey(component)) return undefined;
  }
  return [...byName.values()];
}

/**
 * Classifies a target by its syntax and by the declarations its elements resolve to.
 *
 * @param checker - Checker of the program holding `target`.
 * @param target - The target argument.
 * @returns The {@link TargetForm}.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function targetForm(checker: Checker, target: Expression): Promise<TargetForm> {
  if (!isArrayLiteralExpression(target) && !isObjectLiteralExpression(target)) return "non-literal";
  const elements = literalElements(target);
  if (elements === undefined) return "kept";
  const fixed = await Promise.all(
    elements.map(async ({ node }) => await readsModuleConstant(checker, node)),
  );
  return fixed.every(Boolean) ? "hoistable" : "kept";
}

/**
 * Whether an element gives the same value on every evaluation in a run of its file: it reads a
 * module-level `const` or class, by name or as a member of a namespace import.
 *
 * @param checker - Checker of the program holding `element`.
 * @param element - The element.
 * @returns Whether it reads one.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function readsModuleConstant(checker: Checker, element: Expression): Promise<boolean> {
  const declarations = await declarationsOf(await elementSymbol(checker, element));
  return declarations.some((declaration) => isModuleConstant(declaration));
}

/**
 * The declaring symbol an element names, every import and re-export followed.
 *
 * @param checker - Checker of the program holding `element`.
 * @param element - The element.
 * @returns The symbol, or undefined when `element` is neither an identifier nor a member of a
 *   namespace import.
 * @throws When the compiler process has exited.
 */
async function elementSymbol(
  checker: Checker,
  element: Expression,
): Promise<CheckerSymbol | undefined> {
  if (isIdentifier(element)) return await resolveSymbol(checker, element);
  if (!isPropertyAccessExpression(element) || !isIdentifier(element.expression)) return undefined;
  const receiver = await resolveSymbol(checker, element.expression);
  return isModule(receiver) ? await resolveSymbol(checker, element.name) : undefined;
}

/**
 * Whether a declaration is a class or `const` statement at the top level of its file. A `const` in a
 * block or loop there is not: it can be bound anew each time the block runs.
 *
 * @param declaration - The declaration; a destructured name's is its binding element.
 * @returns Whether its binding never changes once the file has run.
 */
function isModuleConstant(declaration: Node): boolean {
  if (isClassDeclaration(declaration)) return isSourceFile(declaration.parent);
  const variable = bindingOwner(declaration);
  if (!isVariableDeclaration(variable)) return false;
  const list = variable.parent;
  return (
    declarationKind(list) === "const" &&
    isVariableStatement(list.parent) &&
    isSourceFile(list.parent.parent)
  );
}
