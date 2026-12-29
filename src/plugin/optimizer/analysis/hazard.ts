import {
  type BinaryExpression,
  type BindingElement,
  type CallExpression,
  type ElementAccessExpression,
  type Expression,
  type Node,
  NodeFlags,
  type PostfixUnaryExpression,
  type PrefixUnaryExpression,
  type PropertyAccessExpression,
  SyntaxKind,
} from "typescript/ast";
import {
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isComputedPropertyName,
  isElementAccessExpression,
  isIdentifier,
  isObjectBindingPattern,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isTemplateSpan,
  isTokenKind,
  isVariableDeclarationList,
} from "typescript/ast/is";

import {
  type Checker,
  type CheckerSymbol,
  declarationsOf,
  isGlobalValue,
  nodeFileName,
  resolveValueAt,
  type Type,
} from "../compiler.js";
import { type ArchShape, type Op, shapeKey } from "../facts.js";
import { declarationKind, type InlineCallback, skipErased, skipWrappers } from "../syntax.js";
import { type ReadWalk, walkedType } from "./consulted.js";
import { forEachEvaluated } from "./evaluated.js";
import { isDestructuringAssignment, literalElementKey, patternKey, refersTo } from "./roles.js";
import { type PackageRoots, recognize } from "./roots.js";
import { resolveStorageShape } from "./shape.js";
import {
  admitsNumeric,
  anyReadRuns,
  cloneSafe,
  dataOnly,
  isNullishType,
  isPrimitiveType,
  typeReadRuns,
} from "./type-reads.js";
import { viewKey } from "./view-key.js";

/** What hazard classification knows about the call whose callback it walks. */
export interface HazardScope {
  readonly checker: Checker;
  readonly roots: PackageRoots;
  /** The shapes the call iterates; a spawn into a storage of one of them is a hazard. */
  readonly shapes: readonly ArchShape[];
  /** The symbol of the callback's view parameter; undefined when it binds none. */
  readonly view: CheckerSymbol | undefined;
}

/**
 * A `spawn` or `spawnMany` call accepted as hazard-free: its target's static type claims another
 * shape, and `NDEBUG` at the target reads the global. The emitted loop checks the claim with a shape
 * guard at the target, which reads `NDEBUG` there; a declaration of the file could switch the guard
 * off, or throw in its temporal dead zone.
 */
export interface AcceptedSpawn {
  /** The call's storage argument. */
  readonly target: Expression;
  /** The shape-guard key of the shape the target's static type claims. */
  readonly key: string;
}

/** The hazard points of a callback. */
export interface Hazards {
  /**
   * In source order, every node the callback evaluates that can run user code or grow an iterated
   * storage. A spawn whose shape guard cannot read the global `NDEBUG` is one, whatever shape its
   * target claims.
   */
  readonly points: readonly Node[];
  /**
   * In source order of their targets, the spawns accepted as hazard-free whose target holds no
   * hazard point. A cast can forge the static type the acceptance rests on, so the emitted loop
   * must guard each target's shape.
   */
  readonly spawns: readonly AcceptedSpawn[];
  /**
   * The declaration files consulted for spawn targets' shapes and for the types that decide whether a
   * node is a hazard point, sorted and without duplicates.
   */
  readonly declarationFiles: readonly string[];
}

/**
 * Collects the hazard points of a callback by an allowlist: a node is safe only when it is listed
 * as one that can neither run user code nor grow an iterated storage, and every other node is a
 * hazard point. Growing a storage replaces its arrays, and user code can grow any storage, so a
 * single hazard point keeps the inlined loop from holding any array across an access.
 *
 * The parameters, defaults included, and the body are walked; a nested function only for the
 * parts that run when it is created, such as a class's static initializers and computed names.
 *
 * @param scope - The call the callback belongs to.
 * @param fn - The callback.
 * @returns The hazard points, the accepted spawns, and the declaration files consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
export async function hazardPoints(scope: HazardScope, fn: InlineCallback): Promise<Hazards> {
  const walker = new HazardWalker(scope, fn);
  const walked = [...fn.parameters, fn.body];
  const found = await Promise.all(walked.map(async (node) => await walker.walk(node)));
  const points = found.flatMap((part) => part.points);
  const spawns = found
    .flatMap((part) => part.spawns)
    .filter(({ target }) => !points.some((point) => contains(target, point)));
  return { points, spawns, declarationFiles: [...walker.files].toSorted() };
}

/**
 * Kinds whose node runs no user code beyond what its children run: statements and control flow,
 * literals built from their elements, declarations, functions and classes (their bodies run only
 * when called), and type-only wrappers.
 */
const SAFE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.Block,
  SyntaxKind.VariableStatement,
  SyntaxKind.VariableDeclaration,
  SyntaxKind.ExpressionStatement,
  SyntaxKind.IfStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ContinueStatement,
  SyntaxKind.BreakStatement,
  SyntaxKind.ReturnStatement,
  SyntaxKind.LabeledStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.CaseBlock,
  SyntaxKind.CaseClause,
  SyntaxKind.DefaultClause,
  SyntaxKind.ThrowStatement,
  SyntaxKind.TryStatement,
  SyntaxKind.CatchClause,
  SyntaxKind.EmptyStatement,
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.ConditionalExpression,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.PropertyAssignment,
  SyntaxKind.ShorthandPropertyAssignment,
  SyntaxKind.TemplateExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.HeritageClause,
  SyntaxKind.ExpressionWithTypeArguments,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.Constructor,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.ClassStaticBlockDeclaration,
  SyntaxKind.ObjectBindingPattern,
  SyntaxKind.Parameter,
  SyntaxKind.AsExpression,
  SyntaxKind.SatisfiesExpression,
  SyntaxKind.NonNullExpression,
  SyntaxKind.TypeAssertionExpression,
  SyntaxKind.TypeOfExpression,
  SyntaxKind.VoidExpression,
  SyntaxKind.MetaProperty,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
]);

/** The assignments that store their right operand as it is. */
const STORING_OPERATORS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * Binary operators that convert no operand and store none: the logical operators, the comma, and
 * strict equality.
 */
const NON_CONVERTING_OPERATORS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.CommaToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
]);

/** Loose equality operators, which compare against `null` or `undefined` without converting. */
const LOOSE_EQUALITY_OPERATORS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
]);

/**
 * How an ecstatic op reads its arguments: from index `from` on, the properties of each argument, to
 * `depth` levels, or at every depth when `clone` is set, as `setResource`'s deep clone of its value
 * does.
 */
interface Reads {
  readonly from: number;
  readonly depth: number;
  readonly clone: boolean;
}

const READS_NOTHING: Reads = { from: 0, depth: 0, clone: false };

/**
 * How the ops on the allowlist read their object arguments. `register`, `destroyWorld`, and every
 * op not listed may replace a storage's arrays.
 */
const ARGUMENT_READS: ReadonlyMap<Op, Reads> = new Map<Op, Reads>([
  ["get", READS_NOTHING],
  ["has", READS_NOTHING],
  ["hasAny", READS_NOTHING],
  ["alive", READS_NOTHING],
  ["disable", READS_NOTHING],
  ["disableMany", READS_NOTHING],
  ["getTarget", READS_NOTHING],
  ["unlink", READS_NOTHING],
  ["getResource", READS_NOTHING],
  ["resetResource", READS_NOTHING],
  ["getSources", READS_NOTHING],
  ["hasSources", READS_NOTHING],
  ["countSources", READS_NOTHING],
  ["despawn", READS_NOTHING],
  ["despawnMany", READS_NOTHING],
  ["set", { from: 3, depth: 1, clone: false }],
  ["link", { from: 4, depth: 1, clone: false }],
  ["enable", { from: 2, depth: 2, clone: false }],
  ["enableMany", { from: 1, depth: 2, clone: false }],
  ["spawn", { from: 1, depth: 2, clone: false }],
  ["spawnMany", { from: 2, depth: 2, clone: false }],
  ["setResource", { from: 2, depth: 0, clone: true }],
]);

/** The ops whose first argument is the storage they add entities to. */
const SPAWNS: ReadonlySet<Op> = new Set<Op>(["spawn", "spawnMany"]);

/** What a walk found under a node, each list in source order. */
interface Found {
  readonly points: readonly Node[];
  readonly spawns: readonly AcceptedSpawn[];
}

/** A walk that found nothing. */
const NOTHING: Found = { points: [], spawns: [] };

class HazardWalker {
  readonly files = new Set<string>();
  /** The walk every type read shares. */
  readonly #reads: ReadWalk;
  /** The spawns accepted as hazard-free, keyed by their call. */
  readonly #spawns = new Map<Node, AcceptedSpawn>();
  readonly #scope: HazardScope;
  readonly #checker: Checker;

  constructor(scope: HazardScope, callback: InlineCallback) {
    const { checker, roots } = scope;
    this.#scope = scope;
    this.#checker = checker;
    this.#reads = { checker, roots, files: this.files, followed: new Set(), callback };
  }

  /**
   * The hazard points and accepted spawns of a node and of the nodes it evaluates. A token (a
   * literal, an identifier, a keyword, or punctuation) runs nothing. The children are walked
   * alongside the node's own classification, so a file's queries are in flight together and finish
   * in no fixed order; a view part drops their result.
   *
   * @param node - The node to walk.
   * @returns The hazard points and the accepted spawns, each in source order.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async walk(node: Node): Promise<Found> {
    if (isTokenKind(node.kind)) return NOTHING;
    const children: Promise<Found>[] = [];
    forEachEvaluated(node, (child) => {
      children.push(this.walk(child));
    });
    const [own, nested] = await Promise.all([this.#classify(node), Promise.all(children)]);
    if (own === undefined) return NOTHING;
    const spawn = this.#spawns.get(node);
    return {
      points: [...own, ...nested.flatMap((part) => part.points)],
      spawns: [...(spawn === undefined ? [] : [spawn]), ...nested.flatMap((part) => part.spawns)],
    };
  }

  /**
   * The hazard points a node records itself, before those of the nodes it evaluates. A view use
   * reads the storage's columns, which runs no user code, so its operands are not classified as
   * property reads.
   *
   * @param node - The node to classify; not a token.
   * @returns The points, or undefined when the node is part of a view use.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #classify(node: Node): Promise<Node[] | undefined> {
    if (isPropertyAccessExpression(node) || isElementAccessExpression(node)) {
      const [viewPart, runs] = await Promise.all([this.#isViewPart(node), this.#accessRuns(node)]);
      if (viewPart) return undefined;
      return runs ? [node] : [];
    }
    const point = await this.#point(node);
    return point === undefined ? [] : [point];
  }

  /**
   * The hazard point a node other than an access records itself.
   *
   * @param node - The node to classify; not a token.
   * @returns The node recorded: `node` itself or the operand it converts, or undefined when it
   *   records none.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #point(node: Node): Promise<Node | undefined> {
    if (isCallExpression(node)) return unless(node, await this.#safeCall(node));
    if (isBinaryExpression(node)) return await this.#binaryPoint(node);
    if (isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) {
      return await this.#unaryPoint(node);
    }
    if (isTemplateSpan(node) || isComputedPropertyName(node)) {
      // Converting an object to a string or a property key calls its toString or valueOf.
      return unless(node.expression, await this.#primitive(node.expression));
    }
    if (isBindingElement(node)) return unless(node, !(await this.#bindingReadRuns(node)));
    return unless(node, isSafeNode(node));
  }

  /**
   * The hazard point of a prefix or postfix unary expression: `!` converts nothing, and every other
   * operator converts its operand.
   *
   * @param node - The unary expression.
   * @returns `node`, or undefined when it records none.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #unaryPoint(
    node: PrefixUnaryExpression | PostfixUnaryExpression,
  ): Promise<Node | undefined> {
    if (isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) {
      return undefined;
    }
    return unless(node, await this.#primitive(node.operand));
  }

  /**
   * Whether an access is `e.K` or `e.C.f` on the view, in the receiver forms the body walker reads
   * as view uses: through parentheses and non-null assertions, and with the view keys
   * {@link viewKey} reads.
   *
   * @param access - The access to test.
   * @returns Whether `access` is part of a view use.
   * @throws When the compiler process has exited.
   */
  async #isViewPart(access: PropertyAccessExpression | ElementAccessExpression): Promise<boolean> {
    const inner = skipWrappers(access.expression);
    const [key, field] = await Promise.all([
      this.#isViewKey(access),
      isPropertyAccessExpression(access) &&
      (isPropertyAccessExpression(inner) || isElementAccessExpression(inner))
        ? this.#isViewKey(inner)
        : false,
    ]);
    return key || field;
  }

  /**
   * Whether an access reads a view key, as {@link viewKey} decides it, of a receiver the checker
   * resolves to the view.
   *
   * @param access - The access to test.
   * @returns Whether `access` names a key of the view.
   * @throws When the compiler process has exited.
   */
  async #isViewKey(access: PropertyAccessExpression | ElementAccessExpression): Promise<boolean> {
    const { view, shapes } = this.#scope;
    const onView = await refersTo(this.#checker, view, skipWrappers(access.expression));
    return viewKey(access, onView, shapes) !== undefined;
  }

  /**
   * Whether reading or writing through an access can run user code. A private name is not
   * resolved statically. An element access's key that is not primitive converts through its
   * toString or valueOf, and the property a key names can be an accessor of the receiver's type: a
   * literal key names one property, any other key can name every property.
   *
   * @param access - The access to test.
   * @returns Whether the access can run user code.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #accessRuns(access: PropertyAccessExpression | ElementAccessExpression): Promise<boolean> {
    if (isPropertyAccessExpression(access)) {
      if (!isIdentifier(access.name)) return true;
      return await this.#readRuns(access.expression, access.name.text);
    }
    const name = literalElementKey(access);
    const [primitiveKey, runs] = await Promise.all([
      this.#primitive(access.argumentExpression),
      name === undefined
        ? this.#anyReadRuns(access.expression)
        : this.#readRuns(access.expression, name),
    ]);
    return !primitiveKey || runs;
  }

  /**
   * The hazard points of a binary expression: an array or object destructuring assignment (the
   * iterator protocol, or reads through getters), an object stored where a typed array can convert
   * it, and an operator with an object operand, which it converts to a
   * primitive or, for the right operand of `in` and `instanceof`, always an object, probes through
   * a proxy trap or `Symbol.hasInstance`. Loose equality with `null` or `undefined` compares
   * without converting the other operand, so a presence test of an optional slot, `e.C == null`,
   * stays hazard-free.
   *
   * @param node - The binary expression.
   * @returns The node it records: itself or its assignment pattern, or undefined when it records
   *   none.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #binaryPoint(node: BinaryExpression): Promise<Node | undefined> {
    const operator = node.operatorToken.kind;
    if (isDestructuringAssignment(node)) return node.left;
    if (STORING_OPERATORS.has(operator)) return await this.#storePoint(node);
    if (NON_CONVERTING_OPERATORS.has(operator)) return undefined;
    return await this.#conversionPoint(node, LOOSE_EQUALITY_OPERATORS.has(operator));
  }

  /**
   * The hazard point of an assignment that stores its right operand as it is. A typed array
   * converts an object stored into it to a number, whether the assignment names its element or a
   * field of a view, this callback's or an enclosing one's. No type tells such a target from a plain
   * object's property, so every property or element whose type admits a number counts as one.
   *
   * @param node - The assignment.
   * @returns `node`, or undefined when its target is a variable or admits no number, or it stores a
   *   primitive.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #storePoint(node: BinaryExpression): Promise<Node | undefined> {
    const target = skipErased(node.left);
    if (isIdentifier(target)) return undefined;
    const [admitsNumber, primitive] = await Promise.all([
      this.#typeOf(target).then(admitsNumeric),
      this.#primitive(node.right),
    ]);
    return unless(node, !admitsNumber || primitive);
  }

  /**
   * The hazard point of an operator that converts or probes its operands.
   *
   * @param node - The binary expression.
   * @param loose - Whether the operator is `==` or `!=`, which compares a nullish operand without
   *   converting the other.
   * @returns `node`, or undefined when no operand is converted or probed through user code.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #conversionPoint(node: BinaryExpression, loose: boolean): Promise<Node | undefined> {
    const [leftNullish, rightNullish, leftPrimitive, rightPrimitive] = await Promise.all([
      loose && this.#nullish(node.left),
      loose && this.#nullish(node.right),
      this.#primitive(node.left),
      this.#primitive(node.right),
    ]);
    if (leftNullish || rightNullish) return undefined;
    return unless(node, leftPrimitive && rightPrimitive);
  }

  /**
   * Whether an element of an object destructuring pattern can run user code as it reads its
   * property: a rest element reads every property, and a computed key is not known statically.
   *
   * @param element - The binding element.
   * @returns Whether reading the element's property can run user code.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #bindingReadRuns(element: BindingElement): Promise<boolean> {
    const pattern = element.parent;
    if (!isObjectBindingPattern(pattern)) return false;
    if (element.dotDotDotToken !== undefined) return true;
    const key = patternKey(element);
    if (key === undefined) return true;
    return await typeReadRuns(this.#checker, await this.#typeOf(pattern), key);
  }

  /**
   * Whether a call is on the allowlist: a method of the global `Math` whose arguments are all
   * primitive, or an ecstatic op that never replaces the iterated storage's arrays and whose object
   * arguments cannot run a getter at the depth it reads them. `spawn` and `spawnMany` qualify only
   * into a storage whose shape key differs from every iterated one, and only where the guard that
   * checks that shape at run time reads the global `NDEBUG`; such a spawn is recorded for
   * {@link HazardWalker.walk} to report.
   *
   * @param call - The call to test.
   * @returns Whether the call is hazard-free.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #safeCall(call: CallExpression): Promise<boolean> {
    const callee = call.expression;
    const [math, recognized] = await Promise.all([
      isPropertyAccessExpression(callee) && isGlobalValue(this.#checker, callee.expression, "Math"),
      recognize(this.#checker, this.#scope.roots, call),
    ]);
    if (math) return await this.#primitiveArguments(call);
    if (recognized === undefined) return false;
    const reads = ARGUMENT_READS.get(recognized.op);
    if (reads === undefined) return false;
    return await this.#safeOp(call, reads, SPAWNS.has(recognized.op));
  }

  /**
   * Whether a call to an allowlisted ecstatic op is hazard-free: no object argument can run a
   * getter at the depth the op reads it, and a spawn adds to another shape, where the guard that
   * checks that shape at run time reads the global `NDEBUG`. An accepted spawn is recorded for
   * {@link HazardWalker.walk} to report.
   *
   * @param call - The op's call.
   * @param reads - How the op reads its object arguments.
   * @param isSpawn - Whether the op is `spawn` or `spawnMany`.
   * @returns Whether the call is hazard-free.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #safeOp(call: CallExpression, reads: Reads, isSpawn: boolean): Promise<boolean> {
    const args = call.arguments;
    const [spawn, safe] = await Promise.all([
      isSpawn ? this.#elsewhereSpawn(args[0]) : undefined,
      Promise.all(args.slice(reads.from).map(async (arg) => await this.#argumentSafe(reads, arg))),
    ]);
    if (!safe.every(Boolean)) return false;
    if (!isSpawn) return true;
    if (spawn === undefined) return false;
    this.#spawns.set(call, spawn);
    return true;
  }

  /**
   * Whether every argument of a call is primitive. A `Math` method converts each argument to a
   * number, which runs an object's valueOf or toString.
   *
   * @param call - The call to test.
   * @returns Whether no argument can convert through user code.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #primitiveArguments(call: CallExpression): Promise<boolean> {
    const primitive = await Promise.all(
      call.arguments.map(async (arg) => await this.#primitive(arg)),
    );
    return primitive.every(Boolean);
  }

  async #argumentSafe(reads: Reads, arg: Expression): Promise<boolean> {
    const type = await this.#typeOf(arg);
    if (reads.clone) return await cloneSafe(this.#checker, type, arg, new Set());
    return await dataOnly(this.#checker, type, arg, reads.depth);
  }

  /**
   * A spawn into a target that resolves to a shape whose key differs from that of every storage the
   * callback iterates, with `NDEBUG` at the target reading the global. The static shape can be
   * forged by a cast, so the emitted loop guards the target, and that guard reads `NDEBUG` in the
   * target's scope: captured by a declaration of the file, it could not be relied on. The
   * declaration files the shape's resolution consulted are recorded.
   *
   * @param storage - The spawn's storage argument.
   * @returns The target with its shape key, or undefined when the spawn can grow an iterated
   *   storage: the target is missing, its shape does not resolve, the call iterates no resolved
   *   shape, the key matches an iterated one, or a declaration of the file captures `NDEBUG` at the
   *   target.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #elsewhereSpawn(storage: Expression | undefined): Promise<AcceptedSpawn | undefined> {
    if (storage === undefined) return undefined;
    const [{ shape, declarationFiles }, ndebugBound] = await Promise.all([
      resolveStorageShape(this.#checker, storage, this.#scope.roots),
      bindsNdebug(this.#checker, storage),
    ]);
    for (const file of declarationFiles) this.files.add(file);
    const { shapes } = this.#scope;
    if (ndebugBound || shape === undefined || shapes.length === 0) return undefined;
    const key = shapeKey(shape);
    return shapes.every((iterated) => shapeKey(iterated) !== key)
      ? { target: storage, key }
      : undefined;
  }

  /**
   * The static type of an expression or binding pattern, the files that decide it consulted.
   *
   * @param node - The node to type.
   * @returns Its static type.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #typeOf(node: Node): Promise<Type> {
    return await walkedType(this.#reads, node);
  }

  async #readRuns(receiver: Expression, name: string): Promise<boolean> {
    return await typeReadRuns(this.#checker, await this.#typeOf(receiver), name);
  }

  async #anyReadRuns(receiver: Expression): Promise<boolean> {
    return await anyReadRuns(this.#checker, await this.#typeOf(receiver));
  }

  /**
   * Whether an expression's static type holds only primitives, which convert without running user
   * code. The type is read inside every erased wrapper, because an assertion such as
   * `x as unknown as number` hides an object, whose valueOf or toString still runs, behind a
   * primitive type.
   *
   * @param expr - The expression to test.
   * @returns Whether every value of `expr` is a primitive.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #primitive(expr: Expression): Promise<boolean> {
    return await isPrimitiveType(await this.#typeOf(skipErased(expr)));
  }

  /**
   * Whether an expression's static type holds only `null` and `undefined`.
   *
   * @param expr - The expression to test.
   * @returns Whether `expr` is nullish.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #nullish(expr: Expression): Promise<boolean> {
    return await isNullishType(await this.#typeOf(expr));
  }
}

/**
 * Whether `NDEBUG` read at `location` resolves to a binding of the file rather than the global. Any
 * non-ambient declaration of the file counts, whatever the symbol merges it with: an ambient one
 * emits no binding, and one in another file is outside the module at run time, even when a script
 * file's top-level declaration makes the compiler treat it as a global.
 *
 * @param checker - Checker of the program holding `location`.
 * @param location - Where an emitted shape guard would read `NDEBUG`: the iteration call for the
 *   inlined loop's own guard, or the storage argument of a spawn for that spawn's guard.
 * @returns Whether a binding of the file captures `NDEBUG` at `location`.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
export async function bindsNdebug(checker: Checker, location: Node): Promise<boolean> {
  const file = nodeFileName(location);
  const declarations = await declarationsOf(await resolveValueAt(checker, location, "NDEBUG"));
  return declarations.some(
    (declaration) =>
      (declaration.flags & NodeFlags.Ambient) === 0 && nodeFileName(declaration) === file,
  );
}

/**
 * Whether a node of a kind with no classification of its own runs no user code.
 *
 * @param node - The node to test.
 * @returns Whether the node is on the allowlist; a `using` declaration list is not, since leaving
 *   its scope disposes the resource.
 */
function isSafeNode(node: Node): boolean {
  if (isVariableDeclarationList(node)) {
    const kind = declarationKind(node);
    return kind !== "using" && kind !== "await using";
  }
  return SAFE_KINDS.has(node.kind);
}

/**
 * Whether `inner` lies within `outer`'s text.
 *
 * @param outer - The enclosing node.
 * @param inner - The node to test.
 * @returns Whether `inner`'s range is inside `outer`'s.
 */
function contains(outer: Node, inner: Node): boolean {
  return inner.pos >= outer.pos && inner.end <= outer.end;
}

/**
 * The node a classification records.
 *
 * @param node - The node recorded when it is a hazard point.
 * @param safe - Whether it is hazard-free.
 * @returns `node`, or undefined when `safe` is set.
 */
function unless(node: Node, safe: boolean): Node | undefined {
  return safe ? undefined : node;
}
