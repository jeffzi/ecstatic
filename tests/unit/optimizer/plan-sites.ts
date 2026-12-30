/** Builds the call sites a test hands the planner, and what it expects back. */

import type {
  ArchShape,
  Callback,
  NodeID,
  Op,
  Position,
  QueryTarget,
  Reason,
  Site,
  ViewFacts,
} from "../../../src/plugin/optimizer/facts.js";
import type { Bail, EachInlining, EachPass } from "../../../src/plugin/optimizer/plan.js";

/** The view facts of a storage the callback does nothing with its view in. */
const CLEAN_VIEW: ViewFacts = { uses: [], escapes: [] };

/** An `each` site over the one shape `shape` running `cb`, yet to be {@link placed}. */
export function eachOver(shape: ArchShape, cb: Callback): Site {
  return { ...statement("each", cb), shapes: [shape] };
}

/**
 * An `each` site over an array literal of storages running `cb`, yet to be {@link placed}.
 *
 * @param shapes - The shape of each listed storage, in list order.
 * @param cb - The callback, whose own view facts are replaced.
 * @param views - The view facts in each listed storage; clean in every one by default.
 * @returns The site, whose empty list has one view entry, as the analysis reports it.
 */
export function eachOverList(
  shapes: readonly ArchShape[],
  cb: Callback,
  views: readonly ViewFacts[] = shapes.length === 0 ? [CLEAN_VIEW] : shapes.map(() => CLEAN_VIEW),
): Site {
  return { ...statement("each", { ...cb, views }), shapes, arrayLiteral: true };
}

/** A `query` site over `target` running `cb`, yet to be {@link placed}. */
export function queryOver(target: QueryTarget, cb: Callback): Site {
  return { ...statement("query", cb), target };
}

/** The hoisted inlining of the each call `call` at `offset`, with one unfiltered pass over `shape`. */
export function inliningOver(shape: ArchShape, call: NodeID, offset: number): EachInlining {
  return { ...listInliningOver([{ shape }], call, offset), arrayLiteral: false };
}

/** The hoisted inlining of the each call `call` at `offset`, which lists its storages, with `passes`. */
export function listInliningOver(
  passes: readonly EachPass[],
  call: NodeID,
  offset: number,
): EachInlining {
  return {
    op: "each",
    call,
    pos: at(offset),
    arrayLiteral: true,
    passes,
    mode: "hoisted",
    continues: [],
    varToLet: [],
    spawnTargets: [],
  };
}

/** The position of a call starting at `offset` on the first line of main.ts. */
export function at(offset: number): Position {
  return { file: "main.ts", offset, line: 1, column: offset + 1 };
}

/** An inline callback with the given summary: unless overridden, one clean view and no other fact. */
export function callback(overrides: Partial<Callback> = {}): Callback {
  return {
    functionLocal: [],
    views: [CLEAN_VIEW],
    returns: [],
    varDecls: [],
    paramRedeclarations: [],
    hazards: [],
    spawnTargets: [],
    rowCalls: [],
    despawnCalls: 0,
    params: 0,
    firstParam: "none",
    async: false,
    generator: false,
    ndebugBound: false,
    taggedTemplate: false,
    ...overrides,
  };
}

/** A callback with one plain identifier parameter, which passes every callback check. */
export function viewCallback(overrides: Partial<Callback> = {}): Callback {
  return callback({ params: 1, firstParam: "identifier", ...overrides });
}

/** A callback that keeps its call a runtime call: it takes two parameters. */
export function keptCallback(): Callback {
  return callback({ params: 2, firstParam: "identifier" });
}

/** A site for `op` whose call is the whole expression of a statement. */
export function statement(op: Op, cb: Callback | undefined, ...reasons: Reason[]): Site {
  return {
    callback: cb,
    reasons,
    nested: [],
    shapes: [],
    declarationFiles: [],
    root: "",
    pos: at(0),
    call: 0,
    op,
    context: "expression-statement",
    arrayLiteral: false,
  };
}

/** `site` with its call ID, position, and nested sites set. */
export function placed(site: Site, call: NodeID, offset: number, ...nested: Site[]): Site {
  return { ...site, call, pos: at(offset), nested };
}

/** The bail of the call of `op` with ID `call` at `offset` for `reason`. */
export function bailAt(call: NodeID, offset: number, reason: Reason, op: Op = "each"): Bail {
  return { call, op, reason, pos: at(offset) };
}
