/**
 * The syntax that decides a static type: what a declaration, a module, or the control flow around a
 * name reads to give it, found from the tree alone.
 */

import {
  type ArrowFunction,
  type CallExpression,
  type Expression,
  type ForInStatement,
  type ForOfStatement,
  type FunctionDeclaration,
  type FunctionExpression,
  type GetAccessorDeclaration,
  type Identifier,
  type MethodDeclaration,
  type Node,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "typescript/ast";
import {
  isArrayBindingPattern,
  isArrowFunction,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isCallExpression,
  isCaseClause,
  isConditionalExpression,
  isElementAccessExpression,
  isExportAssignment,
  isExportDeclaration,
  isExportSpecifier,
  isExpressionStatement,
  isExternalModuleReference,
  isForInStatement,
  isForOfStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportSpecifier,
  isImportTypeNode,
  isLiteralTypeNode,
  isMethodDeclaration,
  isMethodSignatureDeclaration,
  isObjectBindingPattern,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isQualifiedName,
  isPropertySignatureDeclaration,
  isReturnStatement,
  isShorthandPropertyAssignment,
  isSourceFile,
  isStatement,
  isStringLiteral,
  isSwitchStatement,
  isTypeAliasDeclaration,
  isVariableDeclaration,
  isVariableDeclarationList,
} from "typescript/ast/is";

import { isFunctionMember, outermostWrapper, skipWrappers } from "../syntax.js";

// ---------------------------------------------------------------------------
// What a declaration reads
// ---------------------------------------------------------------------------

/**
 * The parts of a declaration that decide the type of what it declares. A destructured binding is
 * decided by the variable or parameter its pattern belongs to.
 *
 * @param declaration - A declaration.
 * @returns A variable's, parameter's, or class property's annotation and initializer, in that
 *   order, with a `for-of` or `for-in` variable's iterated expression; a function's, method's, or
 *   getter's return type annotation, or its body when it has none; an alias's aliased type; nothing
 *   for a module, whose names are followed where they are read; for any other declaration, its
 *   enclosing statement, so a kind not listed here is read too broadly rather than not at all. What
 *   types an unannotated parameter from context is left to {@link contextRead}.
 */
export function declaredReads(declaration: Node): Node[] {
  const owner = bindingOwner(declaration);
  if (
    isVariableDeclaration(owner) ||
    isParameterDeclaration(owner) ||
    isPropertyDeclaration(owner)
  ) {
    const loop = isVariableDeclaration(owner) ? iteratingLoop(owner) : undefined;
    return [owner.type, owner.initializer, loop?.expression].filter((read) => read !== undefined);
  }
  if (isFunctionWithReturn(owner)) {
    const returned = owner.type ?? owner.body;
    return returned === undefined ? [] : [returned];
  }
  if (isTypeAliasDeclaration(owner)) return [owner.type];
  if (isSourceFile(owner)) return [];
  return [enclosingStatement(owner)];
}

/** What types an unannotated parameter from context. */
export interface ContextRead {
  /** The function the parameter belongs to. */
  readonly fn: Node;
  /** The statement holding `fn`, whose call or annotation types the parameter. */
  readonly statement: Node;
}

/**
 * What types an unannotated parameter, or a binding destructured from one, from context.
 *
 * @param declaration - A declaration.
 * @returns The parameter's function and enclosing statement, or undefined for an annotated
 *   parameter and any other declaration.
 */
export function contextRead(declaration: Node): ContextRead | undefined {
  const owner = bindingOwner(declaration);
  return isParameterDeclaration(owner) && owner.type === undefined
    ? { fn: owner.parent, statement: enclosingStatement(owner) }
    : undefined;
}

/**
 * The `for-of` or `for-in` loop whose head declares a variable.
 *
 * @param variable - A variable declaration.
 * @returns The loop, or undefined when `variable` is not declared in a loop head.
 */
function iteratingLoop(variable: VariableDeclaration): ForOfStatement | ForInStatement | undefined {
  const list = variable.parent;
  if (!isVariableDeclarationList(list)) return undefined;
  const loop = list.parent;
  return isForOfStatement(loop) || isForInStatement(loop) ? loop : undefined;
}

/**
 * The nearest statement holding a node.
 *
 * @param node - The node.
 * @returns The innermost statement that is `node` or holds it, or its source file when none does.
 */
function enclosingStatement(node: Node): Node {
  let current = node;
  while (!isStatement(current) && !isSourceFile(current)) current = current.parent;
  return current;
}

/**
 * The declaration a binding element belongs to, found by walking up through its binding patterns.
 *
 * @param declaration - A declaration.
 * @returns The enclosing variable or parameter declaration of a binding element; `declaration`
 *   itself for any other node.
 */
export function bindingOwner(declaration: Node): Node {
  let node = declaration;
  while (isBindingElement(node) || isObjectBindingPattern(node) || isArrayBindingPattern(node)) {
    node = node.parent;
  }
  return node;
}

// ---------------------------------------------------------------------------
// Names in a file
// ---------------------------------------------------------------------------

/**
 * The identifiers and module specifiers below a node.
 *
 * @param root - The node, itself left out.
 * @returns The names in source order.
 */
export function namesUnder(root: Node): Node[] {
  const names: Node[] = [];
  const visit = (node: Node): void => {
    if (isIdentifier(node) || isModuleSpecifier(node)) names.push(node);
    node.forEachChild(visit);
  };
  root.forEachChild(visit);
  return names;
}

/** Whether a node is the string of an `import(...)` call or type, or of an `import x = require(...)`. */
export function isModuleSpecifier(node: Node): boolean {
  if (!isStringLiteral(node)) return false;
  const { parent } = node;
  if (isCallExpression(parent)) return parent.expression.kind === SyntaxKind.ImportKeyword;
  if (isLiteralTypeNode(parent)) return isImportTypeNode(parent.parent);
  return isExternalModuleReference(parent);
}

/**
 * The identifiers of each file read, by their text. A source file never changes, so its entry holds
 * in every snapshot that serves the file.
 */
const identifiersByText = new WeakMap<SourceFile, ReadonlyMap<string, readonly Identifier[]>>();

/**
 * The identifiers of a file by their text.
 *
 * @param file - The file.
 * @returns Every identifier of the file, in source order under its text.
 */
function identifiersIn(file: SourceFile): ReadonlyMap<string, readonly Identifier[]> {
  const known = identifiersByText.get(file);
  if (known !== undefined) return known;
  const byText = Map.groupBy(namesUnder(file).filter(isIdentifier), ({ text }) => text);
  identifiersByText.set(file, byText);
  return byText;
}

/**
 * The identifiers of a file spelled like one of several names.
 *
 * @param name - An identifier of the file.
 * @param names - The names; one that is no identifier matches nothing.
 * @returns Every identifier of the file of `name` with the text of one of `names`.
 */
export function namesakes(name: Identifier, names: readonly Node[]): Identifier[] {
  const byText = identifiersIn(name.getSourceFile());
  const texts = new Set(names.filter(isIdentifier).map(({ text }) => text));
  return [...texts].flatMap((text) => byText.get(text) ?? []);
}

// ---------------------------------------------------------------------------
// Control flow
// ---------------------------------------------------------------------------

/** The operators whose one operand can narrow or assign the variable the other names. */
const FLOW_OPERATORS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.InKeyword,
]);

/** The statements that run one branch or another by the value of their expression. */
const BRANCHING_STATEMENTS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.IfStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.ForStatement,
]);

/** What can decide the type control flow gives a variable, at one place that names it. */
export interface FlowReads {
  /** The calls it is passed to or called on, any of which can be of a type guard or an assertion. */
  readonly calls: readonly CallExpression[];
  /** What it is compared with or assigned from. */
  readonly operands: readonly Node[];
  /**
   * The names of an unannotated variable initialized from it. A test of a copied property, or of a
   * condition a variable holds, narrows it as the test itself would.
   */
  readonly copies: readonly Identifier[];
  /**
   * Whether it is assigned or tested here, so that a call that never returns, on one of the paths
   * that follow, decides which of its types reach the loop.
   */
  readonly branches: boolean;
}

/**
 * What can narrow or assign the variable or property a name reads, at that name.
 *
 * @param name - The name, or an identifier inside the element or property access that is narrowed.
 * @returns What is found from `name` up to its statement or arrow function.
 */
export function flowReads(name: Node): FlowReads {
  const calls: CallExpression[] = [];
  const operands: Node[] = [];
  const copies: Identifier[] = [];
  let node = name;
  while (!isStatement(node.parent) && !isArrowFunction(node.parent)) {
    const { parent } = node;
    if (isCallExpression(parent)) calls.push(parent);
    if (isBinaryExpression(parent) && FLOW_OPERATORS.has(parent.operatorToken.kind)) {
      operands.push(parent.left === node ? parent.right : parent.left);
    }
    if (isVariableDeclaration(parent) && parent.initializer === node && parent.type === undefined) {
      copies.push(...[parent.name, ...namesUnder(parent.name)].filter(isIdentifier));
    }
    node = parent;
  }
  const statement = node.parent;
  const assigned = operands.length > 0 && isExpressionStatement(statement);
  return {
    calls,
    operands: [...operands, ...statementOperands(statement, node)],
    copies,
    branches: assigned || BRANCHING_STATEMENTS.has(statement.kind),
  };
}

/**
 * What a statement compares its expression with, or assigns to its variable.
 *
 * @param statement - The statement.
 * @param node - A child of `statement`.
 * @returns The iterated expression when `node` is the variable of a `for-of`; the case expressions
 *   when it is the value of a `switch`; nothing otherwise.
 */
function statementOperands(statement: Node, node: Node): Node[] {
  if (isForOfStatement(statement) && statement.initializer === node) return [statement.expression];
  if (isSwitchStatement(statement) && statement.expression === node) {
    return statement.caseBlock.clauses.filter(isCaseClause).map((clause) => clause.expression);
  }
  return [];
}

/**
 * The function whose statements run in one flow with a node.
 *
 * @param node - The node.
 * @returns The innermost function holding `node`, or its source file when none does.
 */
export function flowContainer(node: Node): Node {
  let current = node.parent;
  while (!isSourceFile(current) && !isFunctionLike(current)) current = current.parent;
  return current;
}

/**
 * The functions called as a statement in one flow. The compiler ends the flow at such a call when the
 * function never returns, and only when a dotted name calls it.
 *
 * @param container - A function or source file, as {@link flowContainer} gives it.
 * @returns The expressions naming them, in source order, without the calls of functions nested in
 *   `container`.
 */
export function statementFunctions(container: Node): Expression[] {
  const called: Expression[] = [];
  visitFlow(container, (node) => {
    if (!isExpressionStatement(node) || !isCallExpression(node.expression)) return;
    const callee = node.expression.expression;
    if (isDottedName(callee)) called.push(callee);
  });
  return called;
}

/** Calls `visit` with each node below `container`, in source order, that no nested function holds. */
function visitFlow(container: Node, visit: (node: Node) => void): void {
  container.forEachChild((node) => {
    if (isFunctionLike(node)) return;
    visit(node);
    visitFlow(node, visit);
  });
}

/** Whether a node is a function, whose body runs in a flow of its own. */
function isFunctionLike(node: Node): boolean {
  return (
    isFunctionMember(node) ||
    isFunctionDeclaration(node) ||
    isFunctionExpression(node) ||
    isArrowFunction(node)
  );
}

/** Whether an expression is a name, `this`, or `super`, or a property read off one. */
function isDottedName(expr: Expression): boolean {
  const inner = skipWrappers(expr);
  if (isPropertyAccessExpression(inner)) return isDottedName(inner.expression);
  return (
    isIdentifier(inner) ||
    inner.kind === SyntaxKind.ThisKeyword ||
    inner.kind === SyntaxKind.SuperKeyword
  );
}

// ---------------------------------------------------------------------------
// Called functions
// ---------------------------------------------------------------------------

/**
 * The functions a callee picks one of.
 *
 * @param callee - A callee, without the wrappers around it.
 * @returns The branches of a conditional (`flag ? a : b`) or both operands of a binary expression
 *   (`a ?? b`, `(0, fn)`); undefined for any other callee.
 */
export function calleeBranches(callee: Expression): Expression[] | undefined {
  if (isConditionalExpression(callee)) return [callee.whenTrue, callee.whenFalse];
  if (isBinaryExpression(callee)) return [callee.left, callee.right];
  return undefined;
}

/**
 * The name of the function a callee calls.
 *
 * @param callee - A callee, without the wrappers around it.
 * @returns The callee itself, the property it reads, or the string literal key of its element access;
 *   undefined for any other callee, as the result of a call or any other key.
 */
export function calledName(callee: Expression): Node | undefined {
  if (isIdentifier(callee)) return callee;
  if (isPropertyAccessExpression(callee)) return callee.name;
  if (isElementAccessExpression(callee) && isStringLiteral(callee.argumentExpression)) {
    return callee.argumentExpression;
  }
  return undefined;
}

/**
 * What a callee reads its function off.
 *
 * @param callee - A callee, without the wrappers around it.
 * @returns The object of a property or element access; undefined for any other callee.
 */
export function calledOn(callee: Expression): Expression | undefined {
  return isPropertyAccessExpression(callee) || isElementAccessExpression(callee)
    ? callee.expression
    : undefined;
}

/** What makes the calls of a declared function narrow an argument. */
export interface GuardSource {
  /** The expression whose value the declaration holds, itself read as a callee. */
  readonly value?: Expression;
  readonly reads: readonly Node[];
}

/**
 * The syntax that makes the calls of a declared function narrow an argument.
 *
 * @param declaration - The declaration of a called function.
 * @returns A variable's, parameter's, or property's annotation, or else, for a variable or property,
 *   the value it is initialized with; what {@link guardReads} gives for a function; a method
 *   signature's return type annotation; undefined for any other declaration, which decides it as a
 *   whole.
 */
export function guardSource(declaration: Node): GuardSource | undefined {
  if (isShorthandPropertyAssignment(declaration) && isIdentifier(declaration.name)) {
    return { value: declaration.name, reads: [] };
  }
  if (isPropertyAssignment(declaration)) return { value: declaration.initializer, reads: [] };
  if (isFunctionWithReturn(declaration)) return { reads: guardReads(declaration) };
  const isValue = isVariableDeclaration(declaration) || isPropertyDeclaration(declaration);
  if (
    isValue ||
    isParameterDeclaration(declaration) ||
    isPropertySignatureDeclaration(declaration) ||
    isMethodSignatureDeclaration(declaration)
  ) {
    if (declaration.type !== undefined) return { reads: [declaration.type] };
    if (isValue && declaration.initializer !== undefined) {
      return { value: declaration.initializer, reads: [] };
    }
  }
  return undefined;
}

/**
 * The syntax that makes the calls of a function narrow an argument. A type predicate is inferred from
 * the one `return` of a body, whatever else the body runs, and never from a body with several.
 *
 * @param fn - The function.
 * @returns Its return type annotation, or else its expression body or its block's only `return`
 *   statement; nothing for a block with several or none, or a function without a body.
 */
export function guardReads(fn: FunctionWithReturn): Node[] {
  const { type, body } = fn;
  if (type !== undefined) return [type];
  if (body === undefined) return [];
  if (!isBlock(body)) return [body];
  const returns: Node[] = [];
  visitFlow(body, (node) => {
    if (isReturnStatement(node)) returns.push(node);
  });
  return returns.length === 1 ? returns : [];
}

/** A function whose return type its annotation or body gives. */
type FunctionWithReturn =
  | FunctionDeclaration
  | FunctionExpression
  | ArrowFunction
  | MethodDeclaration
  | GetAccessorDeclaration;

/** Whether a node is a function whose return type its annotation or body gives. */
export function isFunctionWithReturn(node: Node): node is FunctionWithReturn {
  return (
    isFunctionDeclaration(node) ||
    isFunctionExpression(node) ||
    isArrowFunction(node) ||
    isMethodDeclaration(node) ||
    isGetAccessorDeclaration(node)
  );
}

// ---------------------------------------------------------------------------
// Exports and module specifiers
// ---------------------------------------------------------------------------

/** Whether a statement exports something, a re-export such as `export * from` included. */
export function isExport(statement: Node): boolean {
  if (isExportDeclaration(statement) || isExportAssignment(statement)) return true;
  let exported = false;
  statement.forEachChild((child) => {
    exported ||= child.kind === SyntaxKind.ExportKeyword;
  });
  return exported;
}

/**
 * Whether a name is only what a member is read off: `ecs` in `ecs.each` and in `typeof ecs.Enemy`, or
 * the specifier in `import("./ecs.js").Enemy`.
 *
 * @param name - The identifier or module specifier.
 * @returns Whether a member's name follows it, parentheses and non-null assertions skipped.
 */
export function isReceiver(name: Node): boolean {
  const { parent } = name;
  const isMember =
    (isQualifiedName(parent) && parent.right === name) ||
    (isPropertyAccessExpression(parent) && parent.name === name);
  const node = outermostWrapper(isMember ? parent : name);
  const user = node.parent;
  if (isLiteralTypeNode(user)) {
    return isImportTypeNode(user.parent) && user.parent.qualifier !== undefined;
  }
  return (
    (isPropertyAccessExpression(user) && user.expression === node) ||
    (isQualifiedName(user) && user.left === node)
  );
}

/**
 * The node naming what a property or qualified name is read off.
 *
 * @param name - An identifier.
 * @returns The last name of its receiver, parentheses and non-null assertions skipped, or the module
 *   specifier of the import type it qualifies; undefined when `name` is read off neither.
 */
export function receiverOf(name: Identifier): Node | undefined {
  const { parent } = name;
  if (isImportTypeNode(parent) && parent.qualifier === name) {
    return isLiteralTypeNode(parent.argument) ? parent.argument.literal : undefined;
  }
  if (isQualifiedName(parent) && parent.right === name) {
    return isQualifiedName(parent.left) ? parent.left.right : parent.left;
  }
  if (!isPropertyAccessExpression(parent) || parent.name !== name) return undefined;
  const receiver = skipWrappers(parent.expression);
  if (isPropertyAccessExpression(receiver)) return receiver.name;
  return isIdentifier(receiver) ? receiver : undefined;
}

/**
 * The module specifier of the import or export declaration that declares an alias.
 *
 * @param declaration - The alias's declaration.
 * @returns The specifier, or undefined when the alias names a declaration of its own file, as
 *   `export { each }` does.
 */
export function moduleSpecifier(declaration: Node): Node | undefined {
  const statement = enclosingStatement(declaration);
  return isImportDeclaration(statement) || isExportDeclaration(statement)
    ? statement.moduleSpecifier
    : undefined;
}

/**
 * The name an alias asks its module for.
 *
 * @param declaration - The alias's declaration.
 * @returns The name before any `as`; `default` for a default import.
 */
export function importedName(declaration: Node): string {
  if (!isImportSpecifier(declaration) && !isExportSpecifier(declaration)) return "default";
  return (declaration.propertyName ?? declaration.name).text;
}

/**
 * The module specifiers of a file's `export *` declarations, `export * as ns` left out.
 *
 * @param module - A module's declaration.
 * @returns The specifiers in source order; none for an ambient module.
 */
export function starSpecifiers(module: Node): Node[] {
  if (!isSourceFile(module)) return [];
  return module.statements.flatMap((statement) =>
    isExportDeclaration(statement) &&
    statement.exportClause === undefined &&
    statement.moduleSpecifier !== undefined
      ? [statement.moduleSpecifier]
      : [],
  );
}
