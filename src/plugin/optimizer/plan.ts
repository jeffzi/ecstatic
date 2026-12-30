/**
 * Decides, for every ecstatic call site analysis reported, how the optimizer treats it. It reads
 * facts only, so the decisions never depend on the compiler.
 */

import {
  type ArchShape,
  type Callback,
  componentField,
  type EscapeKind,
  type Field,
  type Filter,
  type FilterForm,
  iterates,
  type NamedComponent,
  type NodeID,
  type NonLiteralFilter,
  type Op,
  optionalComponent,
  type Position,
  type QueryComponent,
  type Reason,
  type Return,
  type RowCall,
  shapeComponent,
  type Site,
  type SpawnTarget,
} from "./facts.js";
import { type FoldedFilter, foldFilter, literalElements } from "./fold.js";

/** A call site that keeps its runtime call, with the reason it does. */
export interface Bail {
  /**
   * The thrown value's message for an `INTERNAL` bail, and the line, column, and use of the first
   * escaping reference for a `VIEW_ESCAPES` bail; absent for every other reason.
   */
  readonly detail?: string;
  readonly pos: Position;
  readonly call: NodeID;
  readonly op: Op;
  readonly reason: Reason;
}

/**
 * The message of a thrown value, as an `INTERNAL` bail's detail carries it.
 *
 * @param error - The thrown value.
 * @returns An error's own message, or the value as a string.
 */
export function thrownMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * How an inlined loop reads the storage's arrays. `hoisted` reads each touched column, and the mask
 * and entity arrays, into locals once per call: the body has no hazard point, so no array is
 * replaced while the loop runs. `realloc-safe` reads every array through the storage's component
 * records on each access: a hazard point in the body may grow the storage, which replaces its
 * arrays.
 */
export type Mode = "hoisted" | "realloc-safe";

/** A literal filter of an inlined `each` call, folded against the shape of one pass. */
export interface FoldedPlannedFilter {
  readonly kind: "folded";
  /**
   * The filter's elements, the `all` axis, then `any`, then `none`, each in element order: parallel
   * to `fold.present`. The emitter evaluates them in source order, which an object filter's key
   * order can make differ from this one.
   */
  readonly elements: readonly NamedComponent[];
  readonly fold: FoldedFilter;
}

/** The forms of a non-literal filter an inlined loop can tell apart at runtime, as `each` does. */
export type RuntimeFilterForm = Exclude<FilterForm, "unsupported">;

/**
 * A non-literal filter of an inlined `each` call, which the loop resolves at runtime on every call,
 * caching the resolution in its call site's slot.
 */
export interface RuntimePlannedFilter {
  readonly kind: "runtime";
  /** The filter expression, evaluated once per call. */
  readonly node: NodeID;
  readonly form: RuntimeFilterForm;
}

/** The filter of one pass: folded at build time, or resolved at runtime. */
export type PlannedFilter = FoldedPlannedFilter | RuntimePlannedFilter;

/** The literal filter argument of an inlined `each` call, whatever storages the call iterates. */
export interface LiteralCallFilter {
  readonly kind: "literal";
  /** The filter's elements, in the order of {@link FoldedPlannedFilter.elements}. */
  readonly elements: readonly NamedComponent[];
}

/**
 * The filter argument of an inlined `each` call. The call evaluates it once, ahead of its passes,
 * even when it lists no storage and so has none.
 */
export type CallFilter = LiteralCallFilter | RuntimePlannedFilter;

/** A call on the loop's current entity that an inlined loop makes on its row index instead. */
export interface PlannedRowCall {
  readonly call: RowCall;
  /**
   * The columns a `get` or `set` reads or writes: one for the field form, and one per entry, in
   * entry order, for the record form. A relation's `target` is a number column. Empty for every
   * other op.
   */
  readonly fields: readonly Field[];
}

/** What the inlined loops of every iteration op carry. */
interface LoopInlining {
  /** The callback's own return statements, each of which ends the row as a callback return does. */
  readonly continues: readonly Return[];
  /**
   * The declarations of the callback's own `var` statements and `for` heads, whose names the row
   * binds afresh, as each call of the callback does.
   */
  readonly varToLet: readonly NodeID[];
  readonly pos: Position;
  readonly call: NodeID;
  readonly mode: Mode;
}

/** The rows of one storage an inlined `each` call iterates. */
export interface EachPass {
  /** The storage's archetype shape, which the pass is compiled against. */
  readonly shape: ArchShape;
  /** The call's filter, as it applies to the storage; absent on a call without a filter argument. */
  readonly filter?: PlannedFilter;
  /** The in-loop calls to rewrite in this pass, in source order; absent when there is none. */
  readonly rowCalls?: readonly PlannedRowCall[];
}

/** An `each` call site whose runtime call becomes an inlined loop over the columns of each storage. */
export interface EachInlining extends LoopInlining {
  readonly op: "each";
  /** Whether the call lists its storages in an array literal, whatever the list's length. */
  readonly arrayLiteral: boolean;
  /** The filter argument every pass shares; absent on a call without one. */
  readonly filter?: CallFilter;
  /**
   * One pass per listed storage, in list order, so a storage listed twice has two and an empty list
   * none; exactly one for a call over a single storage.
   */
  readonly passes: readonly EachPass[];
  /**
   * The spawn targets in the body that claim a shape other than every iterated one, each guarded
   * against its claimed shape where the spawn runs: a target that is an iterated storage under a
   * lying cast would grow it, replacing the columns a `hoisted` loop holds. Empty in
   * `realloc-safe` mode, whose loop reads every array afresh after a spawn.
   */
  readonly spawnTargets: readonly SpawnTarget[];
}

/**
 * A `query` call site whose runtime call becomes an inlined loop over every storage its target
 * matches. The calls on its current entity keep their runtime form.
 */
export interface QueryInlining extends LoopInlining {
  readonly op: "query";
  /** The components the target names on its `all` and `any` axes. */
  readonly components: readonly QueryComponent[];
}

/** An iteration call site whose runtime call becomes an inlined loop. */
export type Inlining = EachInlining | QueryInlining;

/**
 * The plan of one file: the sites that keep their runtime call, and the `each` and `query` sites
 * that are rewritten, each `each` with the in-loop calls rewritten along with it.
 */
export interface PlanResult {
  readonly bails: readonly Bail[];
  readonly rewrites: readonly Inlining[];
}

const ESCAPE_USES: { readonly [K in Exclude<EscapeKind, "target">]: string } = {
  view: "the view as a value",
  computed: "a computed access",
  "slot-value": "a slot as a value",
  key: "a key outside the shape",
  "slot-assign": "an assignment to a slot",
  chain: "an optional chain past a field",
  nested: "a reference from a nested function",
  "nested-loop": "a reference from a nested callback that keeps its runtime call",
  destructure: "a destructuring form that does not lower",
  "field-call": "a field called as a method",
  "boolean-arithmetic": "arithmetic on a boolean field",
  eval: "a direct eval",
};

/** The column holding the target of a relation, which `Component.fields` leaves out. */
const TARGET_FIELD: Field = { name: "target", kind: "number" };

/**
 * Whether each form of an `each` over an array literal of storages is inlined: one entry per filter
 * the call can pass, and one for the `realloc-safe` mode, which applies whatever the filter. A form
 * that is off keeps its runtime call silently.
 */
const INLINED_LIST_FORMS: Readonly<
  Record<"unfiltered" | Filter["kind"] | Exclude<Mode, "hoisted">, boolean>
> = {
  unfiltered: true,
  literal: true,
  "non-literal": true,
  "realloc-safe": true,
};

/** The outcome of a site that keeps its runtime call, before its call and position are attached. */
interface Verdict {
  readonly reason: Reason;
  readonly detail?: string;
}

/**
 * The first reason a callback cannot be transplanted.
 *
 * @param callback - Callback of an iteration call, `undefined` when it is not written inline.
 * @returns The reason, or the callback itself when it can be transplanted.
 */
function callbackVerdict(callback: Callback | undefined): Reason | Callback {
  if (callback === undefined) return "CALLBACK_NOT_INLINE";
  if (callback.async) return "CALLBACK_ASYNC";
  if (callback.generator) return "CALLBACK_GENERATOR";
  if (
    callback.firstParam === "other" ||
    callback.params > 1 ||
    callback.paramRedeclarations.length > 0
  ) {
    return "CALLBACK_PARAMS";
  }
  if (callback.functionLocal.length > 0) return "CALLBACK_FUNCTION_BINDINGS";
  return callback;
}

/** The mode of the loop a callback is inlined into. */
function loopMode(callback: Callback): Mode {
  return callback.hazards.length === 0 ? "hoisted" : "realloc-safe";
}

/**
 * Whether a site's target keeps its call a runtime call. Only a hoistable literal is rewritten: over
 * one storage on Node, a loop over any other target is no faster than the call it replaces.
 *
 * @param site - Site to check.
 * @returns `true` for a `query` whose target is no hoistable literal.
 */
function targetKeepsCall({ target }: Site): boolean {
  return target?.hoistable === false;
}

/**
 * Whether a site lists its storages in a form {@link INLINED_LIST_FORMS} turns off.
 *
 * @param site - Site to check.
 * @param callback - The site's callback.
 * @returns `true` for an `each` over an array literal whose filter or mode is off.
 */
function listKeepsCall({ arrayLiteral, filter }: Site, callback: Callback): boolean {
  if (!arrayLiteral) return false;
  const mode = loopMode(callback);
  return (
    !INLINED_LIST_FORMS[filter?.kind ?? "unfiltered"] ||
    (mode !== "hoisted" && !INLINED_LIST_FORMS[mode])
  );
}

/**
 * The first reason that applies to a site, in this order: argument count, a call form analysis
 * recorded as having no rewrite, which leaves nothing to report on the call, statement context, the
 * callback of an iteration op, the first reason analysis recorded on the site, and the call form
 * having no rewrite: every op that does not iterate, an `each` over an array literal in a form that
 * is off, and a `query` whose target is no hoistable literal.
 *
 * @param site - Site to decide.
 * @returns The reason, or the callback of an `each` or `query` whose view escapes, filter form, and
 *   nesting are still to be checked.
 */
function siteReason(site: Site): Reason | Callback {
  if (site.reasons.includes("ARG_COUNT")) return "ARG_COUNT";
  if (site.reasons.includes("OP_NOT_REWRITTEN")) return "OP_NOT_REWRITTEN";
  if (site.context === "other-expression") return "NOT_STATEMENT";
  const recorded = site.reasons[0];
  if (!iterates(site.op)) return recorded ?? "OP_NOT_REWRITTEN";
  const callback = callbackVerdict(site.callback);
  if (typeof callback === "string") return callback;
  if (recorded !== undefined) return recorded;
  if (listKeepsCall(site, callback) || targetKeepsCall(site)) return "OP_NOT_REWRITTEN";
  return callback;
}

/** What the inlining of an eligible iteration site carries whatever its op. */
function loopInlining(site: Site, callback: Callback): LoopInlining {
  return {
    call: site.call,
    pos: site.pos,
    mode: loopMode(callback),
    continues: callback.returns,
    varToLet: callback.varDecls,
  };
}

/**
 * @param site - Eligible `query` site.
 * @param callback - The site's callback.
 * @returns The inlining over the storages the site's target matches.
 * @throws {Error} When the site has no hoistable target with resolved components: analysis records a
 *   reason on every `query` site whose target does not resolve, so an eligible one is an analysis
 *   bug.
 */
function queryInlining(site: Site, callback: Callback): QueryInlining {
  const { target } = site;
  if (target?.components === undefined || !target.hoistable) {
    throw new Error("eligible query site has no resolved target");
  }
  return { op: "query", ...loopInlining(site, callback), components: target.components };
}

/**
 * @param filter - The non-literal filter of an eligible `each` site.
 * @returns The filter, carried for the loop to resolve at runtime.
 * @throws {Error} When the filter's form is unsupported, which keeps an eligible site's runtime
 *   call.
 */
function runtimeFilter({ node, form }: NonLiteralFilter): RuntimePlannedFilter {
  if (form === "unsupported") {
    throw new Error("eligible each site has an unsupported filter");
  }
  return { kind: "runtime", node, form };
}

/**
 * @param filter - The filter of an eligible `each` site.
 * @returns What the call evaluates for it.
 * @throws {Error} When the filter's form is unsupported, as {@link runtimeFilter} does.
 */
function callFilter(filter: Filter): CallFilter {
  return filter.kind === "literal"
    ? { kind: "literal", elements: literalElements(filter) }
    : runtimeFilter(filter);
}

/**
 * @param filter - The filter of an eligible `each` site.
 * @param shape - Shape of the storage one pass iterates.
 * @returns A literal filter folded against `shape`, and any other filter carried for the loop to
 *   resolve at runtime.
 * @throws {Error} When the filter's form is unsupported, as {@link runtimeFilter} does.
 */
function passFilter(filter: Filter, shape: ArchShape): PlannedFilter {
  return filter.kind === "literal"
    ? { kind: "folded", elements: literalElements(filter), fold: foldFilter(filter, shape) }
    : runtimeFilter(filter);
}

/**
 * @param site - Eligible `each` site.
 * @param callback - The site's callback.
 * @returns The inlining with one pass per shape of the site, none with an in-loop call to rewrite.
 * @throws {Error} When a site over a single storage does not hold exactly one shape: analysis records
 *   a reason on every `each` site whose storage does not resolve, so an eligible site without one is
 *   an analysis bug; or when its filter's form is unsupported, which keeps an eligible site's
 *   runtime call.
 */
function eachInlining(site: Site, callback: Callback): EachInlining {
  const { arrayLiteral, filter, shapes } = site;
  if (!arrayLiteral && shapes.length !== 1) {
    throw new Error(`eligible each site has ${shapes.length} shapes, want 1`);
  }
  const loop = loopInlining(site, callback);
  return {
    op: "each",
    ...loop,
    arrayLiteral,
    ...(filter === undefined ? {} : { filter: callFilter(filter) }),
    passes: shapes.map((shape) =>
      filter === undefined ? { shape } : { shape, filter: passFilter(filter, shape) },
    ),
    spawnTargets: loop.mode === "hoisted" ? callback.spawnTargets : [],
  };
}

/**
 * Whether a site's filter keeps its call a runtime call: one whose type does not pin it to a
 * component array or a filter object, which the runtime tells apart from a callback by `typeof` and
 * an inlined loop could not.
 *
 * @param site - Site to check.
 * @returns `true` for a filtered site whose filter is neither literal nor of a runtime form.
 */
function filterKeepsCall(site: Site): boolean {
  const { filter } = site;
  return filter?.kind === "non-literal" && filter.form === "unsupported";
}

/**
 * Whether the emitter writes a site's callback body more than once. A pass whose filter is resolved
 * at runtime, like a `query`, writes it in a loop that tests rows and in one that does not; any
 * other pass writes it once, or not at all when its literal filter folds to a skip.
 *
 * @param site - Site that would be inlined.
 * @returns `true` for every `query`, for an `each` whose filter is resolved at runtime, and for one
 *   with more than one pass that has a loop.
 */
function duplicatesBody({ op, filter, shapes }: Site): boolean {
  if (op === "query" || filter?.kind === "non-literal") return true;
  if (filter === undefined) return shapes.length > 1;
  return shapes.filter((shape) => foldFilter(filter, shape).kind !== "skip").length > 1;
}

/**
 * The columns of a `get` or `set`. The runtime rejects a `set` of a relation's `target`, so only a
 * `get` has a column for it.
 *
 * @param call - Call to rewrite.
 * @param shape - Shape of the iterated storage.
 * @returns The columns the call reads or writes, or `undefined` when the shape lacks the component
 *   or a field the call names.
 */
function accessFields(
  call: Extract<RowCall, { op: "get" | "set" }>,
  shape: ArchShape,
): readonly Field[] | undefined {
  const record = "entries" in call;
  const owner = record ? call.component : call.field.component;
  const component = shapeComponent(shape, owner.name);
  if (component === undefined) return undefined;
  const fields: Field[] = [];
  for (const { name } of record ? call.entries : [call.field]) {
    const readsTarget = call.op === "get" && component.relation && name === TARGET_FIELD.name;
    const field = readsTarget ? TARGET_FIELD : componentField(component, name);
    if (field === undefined) return undefined;
    fields.push(field);
  }
  return fields;
}

/**
 * The columns of a row call whose rewrite the plan allows in one pass, safety aside. The runtime
 * throws for a presence op on a component that is not optional, and for an `enable` or `disable` of a
 * relation, so those have no rewrite.
 *
 * @param call - Call to rewrite.
 * @param shape - Shape of the storage the pass iterates.
 * @param element - Index of the pass, which is that of its storage in the call's list.
 * @returns The columns the call reads or writes, or `undefined` when the call keeps its runtime
 *   call whatever the callback does: its storage argument names another storage than the pass's, the
 *   shape or operands have no rewrite, the rewrite is slower than the call, or `NDEBUG` at the call
 *   names a declaration of the file.
 */
function rowCallFields(
  call: RowCall,
  shape: ArchShape,
  element: number,
): readonly Field[] | undefined {
  if (call.ndebugBound) return undefined;
  if (call.form === "storage" && !call.elements.includes(element)) return undefined;
  switch (call.op) {
    case "has":
    case "hasAny": {
      const optional = call.components.every(
        ({ name }) => optionalComponent(shape, name) !== undefined,
      );
      return optional ? [] : undefined;
    }
    case "enable":
    case "disable": {
      const component = optionalComponent(shape, call.component.name);
      return component === undefined || component.relation ? undefined : [];
    }
    default:
      // On Bun, a row read is slower than the runtime `get` of a storage.
      if (call.op === "get" && call.form === "storage") return undefined;
      return accessFields(call, shape);
  }
}

/**
 * Whether the current entity is still in the loop's row when a row call runs. A nested function can
 * be stored and run after the pass, when the row holds another entity. Elsewhere only code that
 * removes entities, or a hazard point, which can run such code, empties the row.
 *
 * @param call - Call to check.
 * @param callback - The callback that reports the call.
 * @returns Whether the call can act on the row index.
 */
function entityInRow(call: RowCall, callback: Callback): boolean {
  return !call.nested && callback.despawnCalls === 0 && callback.hazards.length === 0;
}

class Planner {
  readonly bails: Bail[] = [];
  readonly rewrites: Inlining[] = [];
  /** The call of every inlined `each` and `query` decided so far. */
  readonly #inlined = new Set<NodeID>();

  /**
   * Appends the outcomes of sites and of their nested sites, in post-order by source offset.
   *
   * @param sites - Sites of one level: the file's top level, or the nested sites of one call.
   */
  appendSites(sites: readonly Site[]): void {
    for (const site of sites.toSorted((a, b) => a.pos.offset - b.pos.offset)) {
      const outcome = this.#planSite(site);
      if ("reason" in outcome) {
        this.bails.push(outcome);
      } else {
        this.#inlined.add(outcome.call);
        this.rewrites.push(outcome);
      }
    }
  }

  /**
   * Plans the sites nested in one site, then decides the site itself, and with an inlined `each`
   * the in-loop calls its callback reports.
   *
   * @param site - Site to plan.
   * @returns The site's inlining when it is eligible, and otherwise its bail: an `INTERNAL` one
   *   carrying the thrown value's message when reading its nested sites or deciding it throws.
   * @throws Whatever reading the site's call, op, or position throws.
   */
  #planSite(site: Site): Bail | Inlining {
    const placement = { call: site.call, op: site.op, pos: site.pos };
    try {
      this.appendSites(site.nested);
      const verdict = this.#verdict(site);
      if ("reason" in verdict) return { ...placement, ...verdict };
      if (site.op === "query") return queryInlining(site, verdict);
      const inlining = eachInlining(site, verdict);
      return { ...inlining, passes: this.#settleRowCalls(verdict, inlining.passes) };
    } catch (error) {
      return { ...placement, reason: "INTERNAL", detail: thrownMessage(error) };
    }
  }

  /**
   * Settles the bails of the in-loop calls an inlined callback reports, which were planned with the
   * sites nested in it.
   *
   * @param callback - Callback of the inlined `each`.
   * @param passes - The passes of its loop.
   * @returns The passes, each with the calls to rewrite in it, in source order.
   */
  #settleRowCalls(callback: Callback, passes: readonly EachPass[]): readonly EachPass[] {
    const settled = callback.rowCalls.map((call) => ({
      call,
      fieldsByPass: this.#settleRowCall(call, callback, passes),
    }));
    return passes.map((pass, element) => {
      const rowCalls = settled.flatMap(({ call, fieldsByPass }): PlannedRowCall[] => {
        const fields = fieldsByPass[element];
        return fields === undefined ? [] : [{ call, fields }];
      });
      return rowCalls.length > 0 ? { ...pass, rowCalls } : pass;
    });
  }

  /**
   * Settles the bail of one in-loop call: a call to rewrite in at least one pass loses its bail, and
   * one that is unsafe there has its reason replaced by `ELISION_UNSAFE`. Every other bail stays, an
   * `INTERNAL` one included.
   *
   * @param call - The in-loop call.
   * @param callback - The callback that reports it.
   * @param passes - The passes of the callback's loop.
   * @returns By pass, the columns the rewritten call reads or writes, or `undefined` where it keeps
   *   its runtime call; empty when it keeps it in every pass.
   */
  #settleRowCall(
    call: RowCall,
    callback: Callback,
    passes: readonly EachPass[],
  ): readonly (readonly Field[] | undefined)[] {
    const index = this.bails.findLastIndex((bail) => bail.call === call.node);
    const bail = this.bails[index];
    if (bail?.reason !== "NOT_STATEMENT" && bail?.reason !== "OP_NOT_REWRITTEN") return [];
    const fieldsByPass = passes.map(({ shape }, element) => rowCallFields(call, shape, element));
    if (fieldsByPass.every((fields) => fields === undefined)) return [];
    if (!entityInRow(call, callback)) {
      this.bails[index] = { ...bail, reason: "ELISION_UNSAFE" };
      return [];
    }
    this.bails.splice(index, 1);
    return fieldsByPass;
  }

  /**
   * Why a site keeps its runtime call.
   *
   * @param site - Site to decide.
   * @returns The verdict, or the callback of an eligible `each` or `query` site.
   */
  #verdict(site: Site): Verdict | Callback {
    const reason = siteReason(site);
    if (typeof reason === "string") return { reason };
    const escape = this.#escapeVerdict(site, reason);
    if (escape !== undefined) return escape;
    // Keep the runtime call for a filter an inlined loop cannot read (unreported or of unsupported
    // form), and for a call that holds an inlined loop in its callback or any other operand: both
    // loops would replace the same source text.
    if (filterKeepsCall(site) || this.#holdsInlined(site.nested)) {
      return { reason: "OP_NOT_REWRITTEN" };
    }
    // Checked last so they are reported only on a call that would otherwise be inlined.
    if (reason.ndebugBound) return { reason: "NDEBUG_BOUND" };
    if (reason.taggedTemplate && duplicatesBody(site)) {
      return { reason: "CALLBACK_TAGGED_TEMPLATE" };
    }
    return reason;
  }

  /**
   * The verdict of the first escaping reference of a callback, in source order, in any storage the
   * site iterates: none for an empty list. A reference from the callback of an inlined nested loop is
   * a use of the view, not an escape.
   *
   * @param site - Site whose callback is checked.
   * @param callback - The site's callback.
   * @returns `UNSUPPORTED_ASSIGNMENT` for a field written as a pattern or `for…of` target,
   *   `VIEW_ESCAPES` naming the reference's line, column, and use for any other, and `undefined`
   *   when no reference escapes.
   */
  #escapeVerdict(site: Site, callback: Callback): Verdict | undefined {
    // The callback of an empty list still has one view entry, for a view it never gets.
    const views = site.arrayLiteral && site.shapes.length === 0 ? [] : callback.views;
    const [first] = views
      .flatMap(({ escapes }) => escapes)
      .filter((escape) => escape.kind !== "nested-loop" || !this.#inlinedChild(site, escape.loop))
      .toSorted((a, b) => a.pos.offset - b.pos.offset);
    if (first === undefined) return undefined;
    if (first.kind === "target") return { reason: "UNSUPPORTED_ASSIGNMENT" };
    const { line, column } = first.pos;
    return {
      reason: "VIEW_ESCAPES",
      detail: `line ${line}, column ${column}: ${ESCAPE_USES[first.kind]}`,
    };
  }

  /**
   * Whether a loop is an inlined one nested directly in a site. A site that holds an inlined loop
   * keeps its runtime call, so a deeper loop always sits inside a call that is not inlined, and a
   * reference from it escapes.
   *
   * @param site - Enclosing site.
   * @param loop - Call of the innermost nested iteration call holding a reference.
   * @returns Whether a reference from that loop's callback lowers.
   */
  #inlinedChild(site: Site, loop: NodeID): boolean {
    return this.#inlined.has(loop) && site.nested.some((nested) => nested.call === loop);
  }

  /**
   * Whether any of sites, at any depth, is an inlined loop.
   *
   * @param sites - Sites to search.
   * @returns `true` when one of them or of their nested sites is an inlined loop.
   */
  #holdsInlined(sites: readonly Site[]): boolean {
    return sites.some((site) => this.#inlined.has(site.call) || this.#holdsInlined(site.nested));
  }
}

/**
 * Decides the sites of one file, nested sites included: an eligible `each` or `query` site gets an
 * inlining, an in-loop call that the inlining of an `each` rewrites is listed in it, and every other
 * site gets a bail.
 *
 * An `each` or `query` is decided only once every site inside its call is: a call that holds
 * an inlined loop keeps its runtime call, and whether a reference to its view from a nested callback
 * escapes depends on whether that callback is inlined.
 *
 * A throw while planning one site, reading its nested sites included, makes that site an `INTERNAL`
 * bail carrying the thrown message; every other site is planned as usual.
 *
 * @param sites - The file's top-level sites.
 * @returns The file's bails and rewrites, each in post-order: the sites of one level, the file's top
 *   level or the nested sites of one call, in ascending source offset, each preceded by its own
 *   nested sites.
 * @throws Whatever reading a site's call, op, or position throws: a site that cannot be placed
 *   cannot carry a bail.
 */
export function plan(sites: readonly Site[]): PlanResult {
  const planner = new Planner();
  planner.appendSites(sites);
  return { bails: planner.bails, rewrites: planner.rewrites };
}
