/**
 * The facts analysis reports about each ecstatic call site of a source file, and the reason catalog
 * that explains why a call keeps its runtime form. Nothing here touches the compiler: a node is
 * named only by its {@link NodeID}.
 */

/**
 * An AST node the analysis reported. IDs are dense from 0 and stable for one source file in one
 * run; the node table maps them back to nodes.
 */
export type NodeID = number;

/**
 * Where a call sits relative to the statement holding it, which decides whether its value can be
 * dropped. `other-expression` is a call whose value is used.
 */
export type StmtContext = "expression-statement" | "arrow-body" | "other-expression";

// ---------------------------------------------------------------------------
// Ops
// ---------------------------------------------------------------------------

/** The public ecstatic functions, one per function the runtime's index exports, in declaration order. */
export const OPS = [
  "each",
  "query",
  "querySources",
  "has",
  "hasAny",
  "enable",
  "disable",
  "get",
  "set",
  "alive",
  "enableMany",
  "disableMany",
  "spawn",
  "spawnMany",
  "despawn",
  "despawnMany",
  "getTarget",
  "link",
  "unlink",
  "getResource",
  "setResource",
  "resetResource",
  "getSources",
  "hasSources",
  "countSources",
  "register",
  "createWorld",
  "destroyWorld",
  "getStorage",
  // `archetype` is the function form, `Archetype` the class-producing form.
  "archetype",
  "Archetype",
  "component",
  "components",
  "relation",
  "resource",
  "ref",
  "f32",
  "f64",
  "i8",
  "i16",
  "i32",
  "u8",
  "u16",
  "u32",
] as const;

/** A public ecstatic function a call site invokes, named as the runtime declares it. */
export type Op = (typeof OPS)[number];

const OP_NAMES: ReadonlySet<string> = new Set(OPS);

function isOp(name: string): name is Op {
  return OP_NAMES.has(name);
}

/**
 * Finds the op whose runtime function is declared as `name`. Names are case-sensitive: `archetype`
 * and `Archetype` are distinct ops.
 *
 * @param name - Function name to look up.
 * @returns The op, or `undefined` when no op has that name.
 */
export function opByName(name: string): Op | undefined {
  return isOp(name) ? name : undefined;
}

/**
 * Whether `op` is an iteration op the optimizer compiles into an inline loop. `querySources` also
 * runs a callback once per entity, but it stays a runtime call, so it does not iterate.
 *
 * @param op - Op to classify.
 * @returns `true` for `each` and `query`.
 */
export function iterates(op: Op): boolean {
  return op === "each" || op === "query";
}

/**
 * The argument counts the runtime's overloads of each iteration op accept. The counts of the ops
 * that act on one entity's row are kept apart, in `analysis/row-calls.ts`.
 */
const ITERATION_ARG_COUNTS: Readonly<Partial<Record<Op, readonly number[]>>> = {
  each: [2, 3],
  query: [3],
};

/**
 * Whether `count` arguments match one of an iteration op's declared overloads. This matches `each`
 * and `query` alone; every other op matches no count.
 *
 * @param op - Op whose overloads are matched.
 * @param count - Number of arguments a call passes.
 * @returns `true` when an overload of `op` accepts `count` arguments.
 */
export function matchesArgCount(op: Op, count: number): boolean {
  return ITERATION_ARG_COUNTS[op]?.includes(count) ?? false;
}

// ---------------------------------------------------------------------------
// Call-site facts
// ---------------------------------------------------------------------------

/** Locates a call in its source file for diagnostics. */
export interface Position {
  readonly file: string;
  /** 0-based position of the call's first token in the file text, in the compiler's own unit. */
  readonly offset: number;
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
}

/** One recognized ecstatic call. */
export interface Site {
  /**
   * Summary of the inline function an `each` or `query` call passes as its last argument;
   * `undefined` when that argument is not an arrow function or function expression, and for every
   * other op.
   */
  readonly callback: Callback | undefined;
  /** Why the call keeps its runtime call, in recorded order; empty while still a candidate. */
  readonly reasons: readonly Reason[];
  /**
   * The ecstatic sites inside an `each` or `query` call, its callback and every other operand
   * alike, in source order; a site inside an inner `each` or `query` is in that one's `nested`.
   * Empty for every other op, whose inner sites sit beside it.
   */
  readonly nested: readonly Site[];
  /**
   * One shape for a single storage, one per element for an array literal of storages. Empty for a
   * `query`, whose storages are known only at run time: its components are in `target`.
   */
  readonly shapes: readonly ArchShape[];
  /**
   * The files whose edit can change how the site is rewritten, sorted and without duplicates: those
   * declaring what analysis consulted, and the modules re-exporting it, with
   * {@link UNRESOLVED_MODULE} and a path when an import on the way names no module. The build
   * reports them as dependencies. Add to it with {@link addDeclarationFile}.
   */
  readonly declarationFiles: string[];
  /**
   * The ecstatic package root whose runtime declares the called function, in the file system's own
   * spelling: the `src/ecstatic/debug.ts` a rewrite copies `DEBUG` from is under it.
   */
  readonly root: string;
  readonly pos: Position;
  readonly call: NodeID;
  readonly op: Op;
  readonly context: StmtContext;
  /**
   * The filter argument of an `each` call that passes one; undefined on every other site, and on an
   * `each` that keeps its runtime form for its callee or its argument count.
   */
  readonly filter?: Filter | undefined;
  /**
   * The target argument of a `query` call; undefined on every other site, and on a `query` that keeps
   * its runtime form for its callee or its argument count.
   */
  readonly target?: QueryTarget | undefined;
  /**
   * Set for an `each` call whose storages argument is an array literal, whatever its length; unset on
   * one that keeps its runtime form for its callee or its argument count.
   */
  readonly arrayLiteral: boolean;
}

/** An expression whose static type pins one component: an argument, or an element of an array. */
export interface NamedComponent {
  readonly node: NodeID;
  /** The component name the type pins. */
  readonly name: string;
}

/**
 * The axes of a filter, in the order `normalizeFilter` reads them and `resolveFilterMasks` takes
 * them.
 */
export const FILTER_AXES = ["all", "any", "none"] as const;

export type FilterAxis = (typeof FILTER_AXES)[number];

/**
 * A filter written as a literal at every level: an array literal, read as its `all` axis, or an
 * object literal whose every property is an axis written as `key: [ … ]`, with no spread, and every
 * element's type pinning one component name. Each axis lists its elements in source order; an
 * omitted axis is empty.
 */
export interface LiteralFilter extends Readonly<Record<FilterAxis, readonly NamedComponent[]>> {
  readonly kind: "literal";
}

/**
 * What a non-literal filter's static type says about its value: `array` when every member of the
 * type is array-like, `object` when every member is a non-array object, `mixed` when members are
 * both, and `unsupported` when the type is `any` or `unknown` or admits `null`, `undefined`, a
 * primitive, or a callable.
 */
export type FilterForm = "array" | "object" | "mixed" | "unsupported";

/** A filter that is not literal, read off its type alone. */
export interface NonLiteralFilter {
  readonly kind: "non-literal";
  /** The filter expression. */
  readonly node: NodeID;
  readonly form: FilterForm;
}

/** The filter argument of an `each` call. */
export type Filter = LiteralFilter | NonLiteralFilter;

/** An axis whose components a `query` callback can read from its view. */
export type QueryAxis = Exclude<FilterAxis, "none">;

/** A component a `query` target names, with the axis naming it. */
export interface QueryComponent extends Component {
  /** `all` when both axes name the component. */
  readonly axis: QueryAxis;
}

/** The target argument of a `query` call. */
export interface QueryTarget {
  /**
   * Whether the target is a literal whose value is the same on every call: an array literal, or an
   * object literal of axes each written as `key: [ … ]`, whose every element, those of `none`
   * included, reads a module-level `const` or class, by name or as a member of a namespace import.
   */
  readonly hoistable: boolean;
  /**
   * The components of the `all` axis, then those only the `any` axis names, each once and in axis
   * order; undefined when the target's type does not pin them. A component of `none` is not listed.
   */
  readonly components: readonly QueryComponent[] | undefined;
}

/**
 * Starts the entry that stands among declaration files for a module specifier that names no module:
 * its file is missing, or holds no import or export yet. The path the specifier names follows it, as
 * written, extension included; nothing does when the specifier is no path. The compiler does not
 * tell which files it looked for. No file name starts with it, as file names are absolute.
 */
export const UNRESOLVED_MODULE = "unresolved:";

/**
 * Adds a declaration file to a site, keeping its list sorted and free of duplicates.
 *
 * @param site - Site whose `declarationFiles` grows.
 * @param file - File the site's facts depend on.
 */
export function addDeclarationFile(site: Site, file: string): void {
  if (site.declarationFiles.includes(file)) return;
  site.declarationFiles.push(file);
  site.declarationFiles.sort();
}

/**
 * The syntactic form of a callback's first parameter. `other` is an identifier or pattern with a
 * default, a rest parameter, or an array pattern.
 */
export type ParamForm = "none" | "identifier" | "object-pattern" | "other";

/** The syntactic summary of the inline function an iteration call passes as its last argument. */
export interface Callback {
  /**
   * In source order, every use of a binding the function expression itself provides: `this`,
   * `arguments`, `new.target`, and each reference to its own name. Always empty for an arrow
   * function, whose `this` and `arguments` belong to the enclosing scope.
   */
  readonly functionLocal: readonly NodeID[];
  /**
   * What the callback does with its view in each storage: one entry per shape of the site, in that
   * order, so a storage listed twice has two and an `each` over an empty array literal has none. A
   * `query`, and an `each` whose storages did not resolve to shapes, has one entry.
   */
  readonly views: readonly ViewFacts[];
  /** In source order, the callback's own return statements, not those of nested functions. */
  readonly returns: readonly Return[];
  /**
   * In source order, the declarations of every `var` statement or `for` head that belongs to the
   * callback, not to a nested function or a class static block.
   */
  readonly varDecls: readonly NodeID[];
  /**
   * In source order, the declarations that take over a name the first parameter binds: the
   * `varDecls` of such a name, which start with the parameter's value, and a function of the body
   * itself with the view's name, which replaces it.
   */
  readonly paramRedeclarations: readonly NodeID[];
  /**
   * In source order, every node the callback evaluates that lies outside the allowlist of nodes
   * unable to run user code or grow an iterated storage. A spawn into another shape is listed when a
   * declaration of the file captures `NDEBUG` at its target: the run-time guard that checks the
   * target's shape would read that declaration in place of the global `NDEBUG`.
   */
  readonly hazards: readonly NodeID[];
  /**
   * In source order, the `spawn` and `spawnMany` calls the callback evaluates that the hazard
   * analysis accepted as hazard-free: their target's static type claims a shape other than every
   * iterated one, and no non-ambient declaration of the file captures `NDEBUG` at the target. A cast
   * can forge the type, so the emitted loop guards each target's shape at run time, and that guard
   * reads the global `NDEBUG`.
   */
  readonly spawnTargets: readonly SpawnTarget[];
  /** In source order, the calls on the loop's current entity, those in nested functions included. */
  readonly rowCalls: readonly RowCall[];
  /**
   * How many `despawn`, `despawnMany`, and `destroyWorld` calls the callback holds, whatever they
   * remove, nested functions included, and whichever installed copy of the package they come from.
   */
  readonly despawnCalls: number;
  /** Declared parameters; a TypeScript `this` parameter is a type annotation and is not counted. */
  readonly params: number;
  readonly firstParam: ParamForm;
  readonly async: boolean;
  readonly generator: boolean;
  /**
   * Whether `NDEBUG` at the call resolves to a declaration of the file rather than the global: the
   * inlined loop's shape guard reads `NDEBUG` at the call, so such a declaration would capture it.
   */
  readonly ndebugBound: boolean;
  /**
   * Whether the callback holds a tagged template, in its body or a parameter default, nested
   * functions and classes included. Each place a tagged template is written passes its tag one
   * strings object, so a loop that writes the body twice would pass two.
   */
  readonly taggedTemplate: boolean;
}

/**
 * The role of a reference to a callback's view parameter:
 *
 * - `id` reads `e.id`.
 * - `field-read` reads a field, `e.C.f`.
 * - `field-assign` assigns a field with `=`, a compound operator, `&&=`, `||=`, or `??=`.
 * - `field-update` increments or decrements a field, prefix or postfix.
 * - `optional-read` reads a field through an optional chain that ends at the field, `e.C?.f`.
 * - `presence` tests a slot in a test position: a condition, the operand of `!`, or an operand of
 *   `&&` or `||` that is itself in one.
 * - `compare` compares a slot with `undefined` or `null`.
 * - `coalesce` is `e.C ?? x` in a test position.
 * - `tag` reads a tag slot's value, `true` or `undefined`.
 * - `alias` declares `const p = e.C` or `const p = e.C!` for a data slot, or binds `p` to the data
 *   slot `C` in a pattern destructuring the view; every reference to `p` is a use with `alias` set.
 * - `destructure` destructures the view, when `comp` is empty, or the data slot `comp`, with an
 *   object pattern every property of which lowers: in the callback's parameter, in a `const` or
 *   `let` declaration, or nested in a pattern of the view. Each property is a use of its own, in
 *   pattern order.
 */
export type UseKind =
  | "id"
  | "field-read"
  | "field-assign"
  | "field-update"
  | "optional-read"
  | "presence"
  | "compare"
  | "coalesce"
  | "tag"
  | "alias"
  | "destructure";

/** An operand of a binary expression. */
export type Operand = "left" | "right";

/** The references a callback makes to its view, classified against one storage. */
export interface ViewFacts {
  /** In source order, the references to the view parameter, and to its slot aliases, that lower. */
  readonly uses: readonly ViewUse[];
  /**
   * In source order, the references to the view parameter, and to its slot aliases, that do not
   * lower, and the direct `eval` calls. The call keeps its runtime form while any is listed, bar
   * the `nested-loop` ones whose loops plan finds inlined.
   */
  readonly escapes: readonly ViewEscape[];
}

/** One reference to a callback's view parameter, or to an alias of one of its slots. */
export interface ViewUse {
  /** The component of every use but `id`. */
  readonly comp: string;
  /** The field of a field use; empty for every other kind. */
  readonly field: string;
  /**
   * The outermost expression the use spans. Inside a pattern it is the binding element of the
   * property; a `destructure` spans the variable declaration of a `const` or `let`, and otherwise
   * the pattern itself.
   */
  readonly node: NodeID;
  readonly kind: UseKind;
  /** Set when the use reaches the slot through an alias, `p.f` rather than `e.C.f`. */
  readonly alias: boolean;
  /**
   * Set when the storage lacks the component `comp` and another listed storage holds it: the slot
   * reads as `undefined` on every row.
   */
  readonly absent?: true | undefined;
  /** The operand of a `compare` use's comparison that is the slot; undefined for every other kind. */
  readonly slotOperand?: Operand | undefined;
}

/**
 * The role of a reference to the view that does not lower:
 *
 * - `view` uses the view itself as a value: passed, stored, compared, or returned.
 * - `computed` reads the view or a slot with a computed key, in an access or a pattern.
 * - `slot-value` uses a data slot, or an alias of one, as a value outside a field, test, or
 *   comparison position.
 * - `key` names a key that is neither `id`, a component of a listed storage, nor a data field of the
 *   component: the storage's own, or when it lacks the component, those the other storages hold.
 * - `slot-assign` assigns or updates a slot or `id`.
 * - `chain` continues an optional chain past the field, `e.C?.f.g`.
 * - `nested` references the view, or an alias, inside a nested function.
 * - `nested-loop` references the view, or an alias, inside the inline callback of a nested
 *   iteration call, which only loop composition can lower.
 * - `target` writes a field as a destructuring-assignment or `for…of` target, or deletes it.
 * - `destructure` destructures the view or a slot in a form that does not lower: a rest element, a
 *   default on a slot, `id`, or a tag, an array pattern, a `var` declaration, or an assignment.
 * - `field-call` calls a field as a method, which runs with the field record as `this`.
 * - `boolean-arithmetic` applies an arithmetic compound operator or an update to a boolean field.
 * - `eval` is a direct `eval` call anywhere in the callback, nested functions included: the
 *   evaluated code can reach the view.
 */
export type EscapeKind =
  | "view"
  | "computed"
  | "slot-value"
  | "key"
  | "slot-assign"
  | "chain"
  | "nested"
  | "nested-loop"
  | "target"
  | "destructure"
  | "field-call"
  | "boolean-arithmetic"
  | "eval";

interface EscapeBase {
  /** Locates the first token of `node`. */
  readonly pos: Position;
  /** The view or alias identifier, the access that reads the slot, key, or field, or the `eval` call. */
  readonly node: NodeID;
}

/** A reference from the inline callback of a nested iteration call. */
interface NestedLoopEscape extends EscapeBase {
  readonly kind: "nested-loop";
  /**
   * The call of the innermost nested iteration call whose inline callback holds the reference. The
   * reference lowers only if that call and every iteration call enclosing it within the callback
   * are inlined.
   */
  readonly loop: NodeID;
}

/** A reference that does not lower whatever the nested calls become. */
interface DirectEscape extends EscapeBase {
  readonly kind: Exclude<EscapeKind, "nested-loop">;
}

/** One reference to the view, or to an alias of one of its slots, that does not lower. */
export type ViewEscape = NestedLoopEscape | DirectEscape;

/**
 * A spawn accepted as adding to another shape than every iterated one, where the guard that checks
 * the shape at run time reads the global `NDEBUG`.
 */
export interface SpawnTarget {
  /** The spawn's storage argument. */
  readonly node: NodeID;
  /** The {@link shapeKey} of the shape the target's static type claims. */
  readonly key: string;
}

/** A field argument written `C.f`, where the static type of `C` pins one component. */
export interface RowField {
  readonly component: NamedComponent;
  readonly name: string;
}

/** One property of a record literal `set` writes. */
export interface RowEntry {
  /** The key. A literal can write one key more than once, and its last value is the one kept. */
  readonly name: string;
  /** The value; for a shorthand property, the identifier that is both key and value. */
  readonly value: NodeID;
}

/** A `has` of one component. */
interface HasOperands {
  readonly op: "has";
  readonly argument: "component";
  readonly components: readonly [NamedComponent];
}

/** A presence test of a non-empty array literal of components, in source order. */
interface PresenceArrayOperands {
  readonly op: "has" | "hasAny";
  readonly argument: "array";
  readonly components: readonly NamedComponent[];
}

/** An `enable` of a single component; the record form is not reported. */
interface EnableOperands {
  readonly op: "enable";
  readonly component: NamedComponent;
  /** The values argument, whatever its form; undefined when the call passes none. */
  readonly values: NodeID | undefined;
}

/** A `disable` of a single component; the array form is not reported. */
interface DisableOperands {
  readonly op: "disable";
  readonly component: NamedComponent;
}

interface GetOperands {
  readonly op: "get";
  readonly field: RowField;
}

interface SetFieldOperands {
  readonly op: "set";
  readonly argument: "field";
  readonly field: RowField;
  readonly value: NodeID;
}

/** A `set` of a record literal whose every key is a plain property name other than `__proto__`. */
interface SetRecordOperands {
  readonly op: "set";
  readonly argument: "record";
  readonly component: NamedComponent;
  /** In source order; empty for an empty record. */
  readonly entries: readonly RowEntry[];
}

/** The op of a {@link RowCall} and the arguments it takes after the entity. */
export type RowOperands =
  | HasOperands
  | PresenceArrayOperands
  | EnableOperands
  | DisableOperands
  | GetOperands
  | SetFieldOperands
  | SetRecordOperands;

/**
 * What the first argument of a {@link RowCall} is: `storage` names a `const` binding the `each` call
 * iterates, alone or as an element of its array literal, and `world` is any expression typed as a
 * `World`, which can be another world than the iterated storage's.
 */
export type RowForm = "storage" | "world";

interface RowCallBase {
  /** The call. */
  readonly node: NodeID;
  readonly form: RowForm;
  /**
   * The indexes, in ascending order, of the listed storages the storage argument names: every element
   * of the array literal that is the same `const` binding, or 0 for a call over one storage. Empty in
   * the `world` form.
   */
  readonly elements: readonly number[];
  /** The storage or world argument. */
  readonly handle: NodeID;
  /** Whether the call sits in code that runs only when called, or when an instance is built. */
  readonly nested: boolean;
  /** Whether `NDEBUG` at the call resolves to a declaration of the file rather than the global. */
  readonly ndebugBound: boolean;
}

/**
 * A call of an op on the loop's current entity: its entity argument is `e.id` of the callback's
 * own view. The names come from the static types and the `C.f` syntax alone; whether the iterated
 * shape holds the component or the field is not decided here.
 */
export type RowCall = RowCallBase & RowOperands;

export interface Return {
  readonly node: NodeID;
  /** Set when an iteration statement or a switch lies between the return and the callback's body. */
  readonly nested: boolean;
}

// ---------------------------------------------------------------------------
// Shapes and shape keys
// ---------------------------------------------------------------------------

/**
 * The column kind a component field is stored in: `boolean` as 1/0 in a numeric column, `number` in
 * a numeric column, `plain` in a plain array.
 */
export type FieldKind = "boolean" | "number" | "plain";

export interface Field {
  readonly name: string;
  readonly kind: FieldKind;
}

export interface Component {
  readonly name: string;
  /**
   * In declaration order. The runtime sorts its own copy by code unit, so code that walks columns by
   * position must sort first.
   */
  readonly fields: readonly Field[];
  /** Marks a relation component; its `fields` exclude `target`. */
  readonly relation: boolean;
}

/** An archetype descriptor's component lists, each in declaration order. */
export interface ArchShape {
  readonly required: readonly Component[];
  /** `optional[k]` has presence bit `1 << k`. */
  readonly optional: readonly Component[];
}

/**
 * Returns the first field, in declaration order, whose name equals `name` exactly.
 *
 * @param component - Component whose fields are searched.
 * @param name - Field name.
 * @returns The field, or `undefined` when the component has none of that name.
 */
export function componentField(component: Component, name: string): Field | undefined {
  return component.fields.find((field) => field.name === name);
}

/**
 * Finds a required or optional component of a shape by name.
 *
 * @param shape - Shape whose components are searched.
 * @param name - Component name.
 * @returns The component, or `undefined` when the shape has none of that name.
 */
export function shapeComponent(shape: ArchShape, name: string): Component | undefined {
  return [...shape.required, ...shape.optional].find((component) => component.name === name);
}

/**
 * Finds an optional component of a shape by name.
 *
 * @param shape - Shape whose optional components are searched.
 * @param name - Component name.
 * @returns The component, or `undefined` when the shape requires or lacks it.
 */
export function optionalComponent(shape: ArchShape, name: string): Component | undefined {
  return shape.optional.find((component) => component.name === name);
}

/**
 * The presence bit of an optional component of a shape, as a row's mask holds it.
 *
 * @param shape - Shape whose optional components are searched.
 * @param name - Component name.
 * @returns `1 << k` for `optional[k]`, which is negative as a signed number for a `k` of 31, or
 *   `undefined` when the shape requires or lacks the component.
 */
export function optionalBit(shape: ArchShape, name: string): number | undefined {
  const index = shape.optional.findIndex((component) => component.name === name);
  return index === -1 ? undefined : 1 << index;
}

const FIELD_KIND_CODES: { readonly [K in FieldKind]: string } = {
  boolean: "b",
  number: "n",
  plain: "p",
};

/**
 * Orders two strings by UTF-16 code unit, as JavaScript's default sort does.
 *
 * @param a - First string.
 * @param b - Second string.
 * @returns A negative number when `a` sorts first, otherwise 1 or 0.
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}

/**
 * Keys one component with its fields sorted by name, whatever their declaration order.
 *
 * @param component - Component to key; its fields are left in declaration order.
 * @returns `c` (or `r` for a relation), the length-prefixed name, then `{…}` holding each field as
 *   `<length>:<name>=<kind>`, the fields sorted by name.
 */
export function componentKey(component: Component): string {
  const fields = component.fields
    .toSorted((x, y) => compareCodeUnits(x.name, y.name))
    .map((field) => `${field.name.length}:${field.name}=${FIELD_KIND_CODES[field.kind]}`);
  const marker = component.relation ? "r" : "c";
  return `${marker}${component.name.length}:${component.name}{${fields.join(",")}}`;
}

/**
 * The key the runtime shape guard compares a storage's archetype against. The runtime guard
 * computes the same string, so the format is a contract between the two:
 *
 * ```text
 * key       = components(required) "|" components(optional)
 * component = ("c" | "r") len ":" name "{" [field ("," field)*] "}"
 * field     = len ":" name "=" ("b" | "n" | "p")
 * ```
 *
 * `r` marks a relation. Fields are sorted by name in UTF-16 code unit order, and each `len` counts
 * UTF-16 code units, as `.length` does. The length prefix keeps a name holding a separator
 * (`component("A,B")`) from reading as two components.
 *
 * @param shape - Shape to key.
 * @returns The shape key.
 */
export function shapeKey(shape: ArchShape): string {
  const required = shape.required.map(componentKey).join("");
  const optional = shape.optional.map(componentKey).join("");
  return `${required}|${optional}`;
}

// ---------------------------------------------------------------------------
// Reasons
// ---------------------------------------------------------------------------

/** Why a call site keeps its runtime call, in catalog order. */
export const REASONS = [
  "SHAPE_UNRESOLVED",
  "STORAGES_DYNAMIC",
  "CALLBACK_NOT_INLINE",
  "CALLBACK_PARAMS",
  "CALLBACK_ASYNC",
  "CALLBACK_GENERATOR",
  "CALLBACK_FUNCTION_BINDINGS",
  "VIEW_ESCAPES",
  "UNSUPPORTED_ASSIGNMENT",
  "INTERNAL",
  "NDEBUG_BOUND",
  "CALLBACK_TAGGED_TEMPLATE",
  "ARG_COUNT",
  "NOT_STATEMENT",
  "OP_NOT_REWRITTEN",
  "ELISION_UNSAFE",
] as const;

/** Why a call site keeps its runtime call. */
export type Reason = (typeof REASONS)[number];
