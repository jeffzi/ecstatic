/** Builds the call sites a test hands the planner, and the positions and bails it expects back. */

import type {
  Callback,
  NodeID,
  Op,
  Position,
  Reason,
  Site,
} from "../../../src/plugin/optimizer/facts.js";
import type { Bail } from "../../../src/plugin/optimizer/plan.js";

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
