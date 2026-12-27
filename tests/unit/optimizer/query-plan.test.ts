import { describe, expect, it } from "vitest";

import type {
  ArchShape,
  Callback,
  Component,
  NodeID,
  Op,
  Position,
  Reason,
  Return,
  RowCall,
  Site,
  ViewEscape,
} from "../../../src/plugin/optimizer/facts.js";
import {
  type Bail,
  type Inlining,
  plan,
  type QueryInlining,
} from "../../../src/plugin/optimizer/plan.js";
import {
  at,
  bailAt,
  callback,
  eachOver,
  inliningOver,
  placed,
  queryOver,
  statement,
  viewCallback,
} from "./plan-sites.js";

const POSITION: Component = {
  name: "Position",
  fields: [{ name: "x", kind: "number" }],
  relation: false,
};

const SHAPE: ArchShape = { required: [POSITION], optional: [] };

/** The target `{ all: [Position], any: [Stunned] }` over module-level constants, at node 60. */
const TARGET = {
  node: 60,
  form: "hoistable",
  components: [
    { ...POSITION, axis: "all" },
    { name: "Stunned", fields: [], relation: false, axis: "any" },
  ],
} as const;

/** The position of the reference {@link escaping} reports. */
const ESCAPE_POS: Position = { file: "main.ts", offset: 307, line: 3, column: 7 };

/** A callback whose view escapes as `escape` says, at {@link ESCAPE_POS}. */
function escaping(
  escape: { readonly kind: "view" } | { readonly kind: "nested-loop"; readonly loop: NodeID },
): Callback {
  const escapes: ViewEscape[] = [{ ...escape, node: 0, pos: ESCAPE_POS }];
  return viewCallback({ escapes });
}

/** A query call over {@link TARGET} with ID `call` at `offset`, holding `nested`. */
function queryAt(call: NodeID, offset: number, cb: Callback, ...nested: Site[]): Site {
  return placed(queryOver(TARGET, cb), call, offset, ...nested);
}

/** An each call over {@link SHAPE} with ID `call` at `offset`, holding `nested`. */
function eachAt(call: NodeID, offset: number, cb: Callback, ...nested: Site[]): Site {
  return placed(eachOver(SHAPE, cb), call, offset, ...nested);
}

/** The hoisted inlining of the query call `call` at `offset` over {@link TARGET}. */
function inlinedAt(call: NodeID, offset: number): QueryInlining {
  return {
    op: "query",
    call,
    pos: at(offset),
    context: "expression-statement",
    target: TARGET,
    mode: "hoisted",
    continues: [],
    varToLet: [],
  };
}

describe("plan", () => {
  describe("when a query site is eligible", () => {
    const returns: Return[] = [
      { node: 11, nested: false },
      { node: 12, nested: true },
    ];

    it.each<{ name: string; site: Site; want: Partial<QueryInlining> }>([
      {
        name: "a hazard-free body, hoisted, carrying its returns and var declarations",
        site: queryAt(3, 40, viewCallback({ returns, varDecls: [21, 22] })),
        want: { continues: returns, varToLet: [21, 22] },
      },
      {
        name: "a body with a hazard point, realloc-safe",
        site: queryAt(3, 40, viewCallback({ hazards: [7] })),
        want: { mode: "realloc-safe" },
      },
      {
        name: "an arrow body, carrying that context",
        site: { ...queryAt(3, 40, viewCallback()), context: "arrow-body" },
        want: { context: "arrow-body" },
      },
    ])("plans an inlining for $name", ({ site, want }) => {
      const result = plan([site]);

      expect(result).toStrictEqual({ bails: [], rewrites: [{ ...inlinedAt(3, 40), ...want }] });
    });

    it("keeps the runtime call of an op on the current entity", () => {
      const call: RowCall = {
        op: "has",
        argument: "component",
        components: [{ node: 91, name: "Stunned" }],
        node: 5,
        form: "world",
        handle: 90,
        nested: false,
        ndebugBound: false,
      };
      const has = placed(statement("has", undefined), 5, 50);

      const result = plan([queryAt(3, 40, viewCallback({ rowCalls: [call] }), has)]);

      expect(result).toStrictEqual({
        bails: [bailAt(5, 50, "OP_NOT_REWRITTEN", "has")],
        rewrites: [inlinedAt(3, 40)],
      });
    });
  });

  describe("when a query site's target is no hoistable literal", () => {
    it.each(["kept", "non-literal"] as const)(
      "keeps the runtime call of a %s target silently",
      (form) => {
        const site: Site = { ...queryAt(3, 40, viewCallback()), target: { ...TARGET, form } };

        const result = plan([site]);

        expect(result).toStrictEqual({
          bails: [bailAt(3, 40, "OP_NOT_REWRITTEN", "query")],
          rewrites: [],
        });
      },
    );

    it("plans an inlining for an each that holds the call", () => {
      const inner: Site = {
        ...queryAt(2, 30, viewCallback()),
        target: { ...TARGET, form: "non-literal" },
      };

      const result = plan([eachAt(1, 10, viewCallback(), inner)]);

      expect(result).toStrictEqual({
        bails: [bailAt(2, 30, "OP_NOT_REWRITTEN", "query")],
        rewrites: [inliningOver(SHAPE, 1, 10)],
      });
    });
  });

  describe("when a query site cannot be inlined", () => {
    /** `site` whose analysis left the target's components unresolved. */
    const unresolved = (site: Site): Site => ({
      ...site,
      reasons: ["SHAPE_UNRESOLVED"],
      target: { ...TARGET, components: undefined },
    });

    it.each<{ name: string; site: Site; reason: Reason; detail?: string }>([
      {
        name: "an async callback before an unresolved target",
        site: unresolved(queryAt(3, 40, callback({ async: true }))),
        reason: "CALLBACK_ASYNC",
      },
      {
        name: "an unresolved target before an escaping view",
        site: unresolved(queryAt(3, 40, escaping({ kind: "view" }))),
        reason: "SHAPE_UNRESOLVED",
      },
      {
        name: "an escaping view before NDEBUG in scope",
        site: queryAt(3, 40, { ...escaping({ kind: "view" }), ndebugBound: true }),
        reason: "VIEW_ESCAPES",
        detail: "line 3, column 7: the view as a value",
      },
      {
        name: "NDEBUG in scope",
        site: queryAt(3, 40, viewCallback({ ndebugBound: true })),
        reason: "NDEBUG_BOUND",
      },
    ])("bails with the reason an each gives: $name", ({ site, reason, detail }) => {
      const want: Bail = {
        ...bailAt(3, 40, reason, "query"),
        ...(detail !== undefined && { detail }),
      };

      const result = plan([site]);

      expect(result).toStrictEqual({ bails: [want], rewrites: [] });
    });

    it("bails as internal when no target was recorded and no reason says why", () => {
      const result = plan([placed(statement("query", viewCallback()), 3, 40)]);

      expect(result).toStrictEqual({
        bails: [
          {
            ...bailAt(3, 40, "INTERNAL", "query"),
            detail: "eligible query site has no resolved target",
          },
        ],
        rewrites: [],
      });
    });
  });

  describe("when a query nests with an each or another query", () => {
    const EACH_LOOP = inliningOver(SHAPE, 2, 30);
    const QUERY_LOOP = inlinedAt(2, 30);
    const intoInner = escaping({ kind: "nested-loop", loop: 2 });

    it.each<{ name: string; site: Site; op: Op; inner: Inlining }>([
      {
        name: "an each that holds an inlined query",
        site: eachAt(1, 10, viewCallback(), queryAt(2, 30, viewCallback())),
        op: "each",
        inner: QUERY_LOOP,
      },
      {
        name: "a query that holds an inlined each",
        site: queryAt(1, 10, viewCallback(), eachAt(2, 30, viewCallback())),
        op: "query",
        inner: EACH_LOOP,
      },
      {
        name: "a query that holds an inlined query",
        site: queryAt(1, 10, viewCallback(), queryAt(2, 30, viewCallback())),
        op: "query",
        inner: QUERY_LOOP,
      },
      {
        name: "an each whose view an inlined query reads",
        site: eachAt(1, 10, intoInner, queryAt(2, 30, viewCallback())),
        op: "each",
        inner: QUERY_LOOP,
      },
      {
        name: "a query whose view an inlined query reads",
        site: queryAt(1, 10, intoInner, queryAt(2, 30, viewCallback())),
        op: "query",
        inner: QUERY_LOOP,
      },
    ])(
      "keeps the runtime call of $name silently and plans the inner alone",
      ({ site, op, inner }) => {
        const result = plan([site]);

        expect(result).toStrictEqual({
          bails: [bailAt(1, 10, "OP_NOT_REWRITTEN", op)],
          rewrites: [inner],
        });
      },
    );

    it("reports the escape of an each's view into the callback of a query that keeps its call", () => {
      const inner = queryAt(2, 30, callback({ async: true }));

      const result = plan([eachAt(1, 10, intoInner, inner)]);

      expect(result).toStrictEqual({
        bails: [
          bailAt(2, 30, "CALLBACK_ASYNC", "query"),
          {
            ...bailAt(1, 10, "VIEW_ESCAPES"),
            detail:
              "line 3, column 7: a reference from a nested callback that keeps its runtime call",
          },
        ],
        rewrites: [],
      });
    });
  });
});
