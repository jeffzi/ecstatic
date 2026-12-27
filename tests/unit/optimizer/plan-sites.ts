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
} from "../../../src/plugin/optimizer/facts.js";
import type { Bail, EachInlining } from "../../../src/plugin/optimizer/plan.js";

/** An `each` site over the one shape `shape` running `cb`, yet to be {@link placed}. */
export function eachOver(shape: ArchShape, cb: Callback): Site {
  return { ...statement("each", cb), shapes: [shape] };
}

/** A `query` site over `target` running `cb`, yet to be {@link placed}. */
export function queryOver(target: QueryTarget, cb: Callback): Site {
  return { ...statement("query", cb), target };
}

/** The hoisted inlining over `shape` of the each call `call` at `offset`, every list empty. */
export function inliningOver(shape: ArchShape, call: NodeID, offset: number): EachInlining {
  return {
    op: "each",
    call,
    pos: at(offset),
    shape,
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

/** An inline callback with the given summary, every list empty unless overridden. */
export function callback(overrides: Partial<Callback> = {}): Callback {
  return {
    functionLocal: [],
    viewUses: [],
    escapes: [],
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
