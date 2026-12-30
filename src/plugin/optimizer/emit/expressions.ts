/**
 * The expressions and declarations the inlined loop is built from, through the factory alone, and
 * the reads of a source expression's shape the lowering keys on.
 */

import {
  type BinaryOperator,
  type BindingName,
  type Expression,
  getSynthesizedDeepClone,
  type Node,
  NodeFlags,
  type ObjectLiteralElementLike,
  type PropertyName,
  type Statement,
  type StringLiteral,
  SyntaxKind,
  TokenFlags,
  type VariableDeclaration,
} from "typescript/ast";
import {
  createArrayLiteralExpression,
  createBinaryExpression,
  createCallExpression,
  createComputedPropertyName,
  createConditionalExpression,
  createElementAccessExpression,
  createExpressionStatement,
  createIdentifier,
  createKeywordExpression,
  createNumericLiteral,
  createObjectLiteralExpression,
  createParenthesizedExpression,
  createPrefixUnaryExpression,
  createPropertyAccessExpression,
  createPropertyAssignment,
  createStringLiteral,
  createToken,
  createVariableDeclaration,
  createVariableDeclarationList,
  createVariableStatement,
  createVoidExpression,
} from "typescript/ast/factory";
import {
  isArrowFunction,
  isClassExpression,
  isElementAccessExpression,
  isExpression,
  isExpressionStatement,
  isFunctionExpression,
  isPropertyAccessExpression,
} from "typescript/ast/is";

import type { Field, ViewUse } from "../facts.js";
import { outermostParens, skipErased } from "../syntax.js";

const DEFINED_LITERALS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.NumericLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateExpression,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
]);

/** Visits a node of the body, returning what it becomes. */
export type Visit = (node: Node) => Node;

/** The names a property access can spell; any other name is read with an element access. */
export const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/u;

/**
 * A variable declaration.
 *
 * @param name - The name declared, or a pattern.
 * @param initializer - Its value, if any.
 * @returns `name = initializer`, or `name` alone.
 */
export function declaration(
  name: string | BindingName,
  initializer?: Expression,
): VariableDeclaration {
  const bound = typeof name === "string" ? createIdentifier(name) : name;
  return createVariableDeclaration(bound, undefined, undefined, initializer);
}

/**
 * A `const` statement.
 *
 * @param declarations - What it declares.
 * @returns The statement.
 */
export function constStatement(declarations: readonly VariableDeclaration[]): Statement {
  return createVariableStatement(
    undefined,
    createVariableDeclarationList(declarations, NodeFlags.Const),
  );
}

/**
 * A `const` statement for a list of declarations that may be empty.
 *
 * @param declarations - What it declares.
 * @returns The statement in a list of its own, or `[]` without declarations.
 */
export function constStatements(declarations: readonly VariableDeclaration[]): Statement[] {
  return declarations.length === 0 ? [] : [constStatement(declarations)];
}

/**
 * A `let` statement.
 *
 * @param declarations - What it declares.
 * @returns The statement.
 */
export function letStatement(declarations: readonly VariableDeclaration[]): Statement {
  return createVariableStatement(
    undefined,
    createVariableDeclarationList(declarations, NodeFlags.Let),
  );
}

/**
 * A binary expression.
 *
 * @param left - The left operand.
 * @param operator - The operator.
 * @param right - The right operand.
 * @returns `left operator right`.
 */
export function binary(left: Expression, operator: BinaryOperator, right: Expression): Expression {
  return createBinaryExpression(undefined, left, undefined, createToken(operator), right);
}

/**
 * A numeric literal.
 *
 * @param text - How it is spelled.
 * @returns The literal.
 */
export function numeric(text: string): Expression {
  return createNumericLiteral(text, TokenFlags.None);
}

/**
 * A string literal.
 *
 * @param text - The string's value.
 * @returns The literal.
 */
export function string(text: string): StringLiteral {
  return createStringLiteral(text, TokenFlags.None);
}

/**
 * A member read.
 *
 * @param object - The object read from.
 * @param name - The member's name.
 * @returns `object.name`, or `object["name"]` when `name` is no identifier.
 */
export function member(object: Expression, name: string): Expression {
  if (IDENTIFIER_NAME.test(name)) {
    return createPropertyAccessExpression(
      object,
      undefined,
      createIdentifier(name),
      NodeFlags.None,
    );
  }
  return elementAt(object, string(name));
}

/**
 * A plain, non-optional element access node: reads `array` at a computed index.
 *
 * @param array - The array read from.
 * @param index - The index.
 * @returns `array[index]`.
 */
export function elementAt(array: Expression, index: Expression): Expression {
  return createElementAccessExpression(array, undefined, index, NodeFlags.None);
}

/**
 * `key: value` in an object literal or assignment pattern.
 *
 * @param key - The property name.
 * @param value - The value, or the assignment target.
 * @returns The property assignment.
 */
export function propertyAssignment(key: PropertyName, value: Expression): ObjectLiteralElementLike {
  return createPropertyAssignment(undefined, key, undefined, undefined, value);
}

/**
 * An array literal printed on one line.
 *
 * @param elements - Its elements.
 * @returns `[...elements]`.
 */
export function arrayLiteral(elements: readonly Expression[]): Expression {
  return createArrayLiteralExpression(elements, false);
}

/**
 * The key that gives an object literal an own property.
 *
 * @param name - The property's name.
 * @returns `name`, as a string when it is no identifier, and as `["__proto__"]` for `__proto__`: any
 *   other spelling of that key sets the literal's prototype and adds no property.
 */
function propertyKey(name: string): PropertyName {
  if (name === "__proto__") return createComputedPropertyName(string(name));
  return IDENTIFIER_NAME.test(name) ? createIdentifier(name) : string(name);
}

/**
 * An object literal printed on one line.
 *
 * @param entries - The name and value of each property, in order.
 * @returns `{ name: value, ... }`, a name that is no identifier spelled as a string.
 */
export function recordLiteral(
  entries: readonly (readonly [name: string, value: Expression])[],
): Expression {
  return createObjectLiteralExpression(
    entries.map(([name, value]) => propertyAssignment(propertyKey(name), value)),
    false,
  );
}

/**
 * A plain, non-optional call.
 *
 * @param callee - The function called.
 * @param args - The arguments.
 * @returns `callee(...args)`.
 */
export function call(callee: Expression, args: readonly Expression[]): Expression {
  return createCallExpression(callee, undefined, undefined, args, NodeFlags.None);
}

/**
 * A call of a member of the internal entry's namespace import.
 *
 * @param namespace - The name of the namespace import.
 * @param name - The member called.
 * @param args - The arguments.
 * @returns `namespace.name(...args)`.
 */
export function namespaceCall(
  namespace: string,
  name: string,
  args: readonly Expression[],
): Expression {
  return call(member(createIdentifier(namespace), name), args);
}

/**
 * A copy of the runtime's `DEBUG` initializer. It reads no binding of the file, so it can be
 * evaluated even before the module's body has run.
 *
 * @param debug - The runtime's `DEBUG` initializer.
 * @returns `(<DEBUG initializer>)`.
 */
export function debugGate(debug: Expression): Expression {
  return parenthesized(getSynthesizedDeepClone(debug));
}

/**
 * A check that runs only where the runtime's `DEBUG` holds.
 *
 * @param gate - A {@link debugGate}, or a local of the loop holding one.
 * @param check - The check.
 * @returns `gate && check`.
 */
export function debugGated(gate: Expression, check: Expression): Expression {
  return binary(gate, SyntaxKind.AmpersandAmpersandToken, check);
}

/**
 * Checks that run in order, only where the runtime's `DEBUG` holds.
 *
 * @param gate - The gate, as {@link debugGated} takes it.
 * @param checks - The checks, first to last.
 * @returns `gate && (first, ..., last);`, or no statement without checks.
 */
export function debugChecks(gate: Expression, checks: readonly Expression[]): Statement[] {
  const rest = [...checks];
  const last = rest.pop();
  if (last === undefined) return [];
  return [createExpressionStatement(debugGated(gate, commaList(...rest, last)))];
}

/**
 * An expression in parentheses, so the printer keeps the lowering's grouping wherever it lands.
 *
 * @param expression - The expression.
 * @returns `(expression)`.
 */
export function parenthesized(expression: Expression): Expression {
  return createParenthesizedExpression(expression);
}

/**
 * Expressions evaluated in order as one.
 *
 * @param expressions - The expressions, first to last.
 * @returns `(first, ..., last)`, which yields the last expression's value, or the one expression
 *   alone.
 */
export function commaList(...expressions: readonly [...Expression[], Expression]): Expression {
  if (expressions.length === 1) return expressions[0];
  return parenthesized(
    expressions.reduce((list, next) => binary(list, SyntaxKind.CommaToken, next)),
  );
}

/**
 * An assignment.
 *
 * @param target - What is assigned.
 * @param value - The value assigned.
 * @returns `target = value`.
 */
export function assignTo(target: Expression, value: Expression): Expression {
  return binary(target, SyntaxKind.EqualsToken, value);
}

/**
 * A value that keeps the name it has where it is written, wherever the lowering moves it. JavaScript
 * names an anonymous function or class after the binding, assigned variable or property key it is
 * the whole value of, so moving one renames it.
 *
 * @param value - The value moved.
 * @param name - The name an anonymous function or class has where it is written: that of its
 *   binding or key, or `""` where it is an argument or is assigned to a member.
 * @returns `{ name: value }.name`, or `(0, value)` when `name` is empty, for an anonymous function
 *   or class; any other value alone.
 */
export function keepName(value: Expression, name: string): Expression {
  const inner = skipErased(value);
  const anonymous =
    isArrowFunction(inner) ||
    ((isFunctionExpression(inner) || isClassExpression(inner)) && inner.name === undefined);
  if (!anonymous) return value;
  if (name === "") return commaList(numeric("0"), value);
  return member(recordLiteral([[name, value]]), name);
}

/**
 * The boolean field getter's decoding of a stored element.
 *
 * @param element - The stored element.
 * @returns `(element !== 0)`.
 */
export function decode(element: Expression): Expression {
  return parenthesized(binary(element, SyntaxKind.ExclamationEqualsEqualsToken, numeric("0")));
}

/**
 * A strict test against 0, parenthesized to stand as an operand.
 *
 * @param value - The number.
 * @returns `(value === 0)`.
 */
export function isZero(value: Expression): Expression {
  return parenthesized(binary(value, SyntaxKind.EqualsEqualsEqualsToken, numeric("0")));
}

/**
 * A logical not, with no parentheses of its own.
 *
 * @param operand - What is negated.
 * @returns `!operand`.
 */
export function negate(operand: Expression): Expression {
  return createPrefixUnaryExpression(SyntaxKind.ExclamationToken, operand);
}

/**
 * The boolean field setter's encoding of the value it is given, as `fieldAccessorsFor`
 * (`src/ecstatic/entity/each.ts`) builds it.
 *
 * @param value - The value assigned.
 * @returns `(value === true ? 1 : 0)`.
 */
export function encode(value: Expression): Expression {
  const isTrue = binary(value, SyntaxKind.EqualsEqualsEqualsToken, keyword(SyntaxKind.TrueKeyword));
  return conditional(isTrue, numeric("1"), numeric("0"));
}

/**
 * A stored element as the field's getter yields it.
 *
 * @param field - The field the element belongs to.
 * @param element - The stored element.
 * @returns `(element !== 0)` for a boolean field, else `element`.
 */
export function decodeField(field: Field, element: Expression): Expression {
  return field.kind === "boolean" ? decode(element) : element;
}

/**
 * A value as the field's setter stores it.
 *
 * @param field - The field written.
 * @param value - The value assigned.
 * @returns `(value === true ? 1 : 0)` for a boolean field, else `value`.
 */
export function encodeField(field: Field, value: Expression): Expression {
  return field.kind === "boolean" ? encode(value) : value;
}

/**
 * The bits of a row's mask that some presence bits select.
 *
 * @param mask - The mask, or its complement.
 * @param bits - The presence bits.
 * @returns `(mask & bits)`.
 */
export function maskBits(mask: Expression, bits: Expression): Expression {
  return parenthesized(binary(mask, SyntaxKind.AmpersandToken, bits));
}

/**
 * A conditional expression.
 *
 * @param condition - The test.
 * @param whenTrue - The value when the test holds.
 * @param whenFalse - The value otherwise.
 * @returns `(condition ? whenTrue : whenFalse)`.
 */
export function conditional(
  condition: Expression,
  whenTrue: Expression,
  whenFalse: Expression,
): Expression {
  return parenthesized(
    createConditionalExpression(
      condition,
      createToken(SyntaxKind.QuestionToken),
      whenTrue,
      createToken(SyntaxKind.ColonToken),
      whenFalse,
    ),
  );
}

/**
 * A value guarded by a condition.
 *
 * @param condition - The test.
 * @param whenTrue - The value when the test holds.
 * @returns `(condition ? whenTrue : undefined)`.
 */
export function orUndefined(condition: Expression, whenTrue: Expression): Expression {
  return conditional(condition, whenTrue, undefinedValue());
}

/**
 * An assignment that leaves its target as it is when the value is `undefined`.
 *
 * @param local - The variable that holds the value.
 * @param assignment - The assignment.
 * @returns `local !== void 0 && (assignment)`.
 */
export function unlessUndefined(local: string, assignment: Expression): Expression {
  const defined = binary(
    createIdentifier(local),
    SyntaxKind.ExclamationEqualsEqualsToken,
    undefinedValue(),
  );
  return binary(defined, SyntaxKind.AmpersandAmpersandToken, parenthesized(assignment));
}

/**
 * The `undefined` value, spelled so no binding named `undefined` can shadow it.
 *
 * @returns `void 0`.
 */
export function undefinedValue(): Expression {
  return createVoidExpression(numeric("0"));
}

/**
 * A `true`, `false`, or `null` literal.
 *
 * @param kind - The keyword.
 * @returns The keyword expression.
 */
export function keyword(
  kind: SyntaxKind.TrueKeyword | SyntaxKind.FalseKeyword | SyntaxKind.NullKeyword,
): Expression {
  return createKeywordExpression(kind);
}

/**
 * Whether the value of an expression may be read: it is not the whole of an expression statement.
 *
 * @param node - The expression.
 * @returns Whether its value is used.
 */
export function isValueUsed(node: Node): boolean {
  return !isExpressionStatement(outermostParens(node).parent);
}

/**
 * Whether an expression's syntax alone shows that its value is not `undefined`. Its type cannot: a
 * cast can hide `undefined`.
 *
 * @param node - The expression as written.
 * @returns Whether it is a literal, under any parentheses and casts.
 */
export function isDefinedLiteral(node: Expression): boolean {
  return DEFINED_LITERALS.has(skipErased(node).kind);
}

/**
 * The slot expression of a field use: `e.C` in `e.C.f`.
 *
 * @param node - The field access, under any parentheses, non-null assertions, and casts.
 * @param use - The field use.
 * @returns The expression the field is read from.
 * @throws Error when `node` is no member access.
 */
export function slotOf(node: Node, use: ViewUse): Expression {
  const access = isExpression(node) ? skipErased(node) : node;
  if (isPropertyAccessExpression(access) || isElementAccessExpression(access)) {
    return access.expression;
  }
  throw new Error(`emit: the field use of ${use.comp}.${use.field} is no member access`);
}
