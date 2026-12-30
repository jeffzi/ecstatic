import { describe, expect, it } from "vitest";

import type {
  Callback,
  Component,
  NodeID,
  Return,
  RowCall,
  Site,
  ViewEscape,
} from "../../../src/plugin/optimizer/facts.js";
import { plan, type QueryInlining } from "../../../src/plugin/optimizer/plan.js";
import { at, bailAt, placed, queryOver, statement, viewCallback } from "./plan-sites.js";

const POSITION: Component = {
  name: "Position",
  fields: [{ name: "x", kind: "number" }],
  relation: false,
};

/** The target `{ all: [Position], any: [Stunned] }` over module-level constants. */
const TARGET = {
  hoistable: true,
  components: [
    { ...POSITION, axis: "all" },
    { name: "Stunned", fields: [], relation: false, axis: "any" },
  ],
} as const;

/** A query call over {@link TARGET} with ID `call` at `offset`, holding `nested`. */
function queryAt(call: NodeID, offset: number, cb: Callback, ...nested: Site[]): Site {
  return placed(queryOver(TARGET, cb), call, offset, ...nested);
}

/** The hoisted inlining of the query call `call` at `offset` over {@link TARGET}. */
function inlinedAt(call: NodeID, offset: number): QueryInlining {
  return {
    op: "query",
    call,
    pos: at(offset),
    components: TARGET.components,
    mode: "hoisted",
    continues: [],
    varToLet: [],
  };
}

describe("plan", () => {
  describe("when a query site is eligible", () => {
    it("plans a hoisted inlining carrying the body's returns and var declarations", () => {
      const returns: Return[] = [
        { node: 11, nested: false },
        { node: 12, nested: true },
      ];

      const result = plan([queryAt(3, 40, viewCallback({ returns, varDecls: [21, 22] }))]);

      expect(result).toStrictEqual({
        bails: [],
        rewrites: [{ ...inlinedAt(3, 40), continues: returns, varToLet: [21, 22] }],
      });
    });

    it("keeps the runtime call of an op on the current entity", () => {
      const call: RowCall = {
        op: "has",
        argument: "component",
        components: [{ node: 91, name: "Stunned" }],
        node: 5,
        form: "world",
        elements: [],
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

  it("keeps the runtime call of a query whose target is no hoistable literal silently, even when its callback holds a tagged template", () => {
    const site: Site = {
      ...queryAt(3, 40, viewCallback({ taggedTemplate: true })),
      target: { ...TARGET, hoistable: false },
    };

    const result = plan([site]);

    expect(result).toStrictEqual({
      bails: [bailAt(3, 40, "OP_NOT_REWRITTEN", "query")],
      rewrites: [],
    });
  });

  describe("when a query site cannot be inlined", () => {
    it("bails when NDEBUG is in scope", () => {
      const result = plan([queryAt(3, 40, viewCallback({ ndebugBound: true }))]);

      expect(result).toStrictEqual({
        bails: [bailAt(3, 40, "NDEBUG_BOUND", "query")],
        rewrites: [],
      });
    });

    it("bails when its callback holds a tagged template", () => {
      const result = plan([queryAt(3, 40, viewCallback({ taggedTemplate: true }))]);

      expect(result).toStrictEqual({
        bails: [bailAt(3, 40, "CALLBACK_TAGGED_TEMPLATE", "query")],
        rewrites: [],
      });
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

  it("plans only the inner query when it reads the outer query's view", () => {
    const escapes: ViewEscape[] = [
      {
        kind: "nested-loop",
        loop: 2,
        node: 0,
        pos: { file: "main.ts", offset: 307, line: 3, column: 7 },
      },
    ];

    const result = plan([
      queryAt(
        1,
        10,
        viewCallback({ views: [{ uses: [], escapes }] }),
        queryAt(2, 30, viewCallback()),
      ),
    ]);

    expect(result).toStrictEqual({
      bails: [bailAt(1, 10, "OP_NOT_REWRITTEN", "query")],
      rewrites: [inlinedAt(2, 30)],
    });
  });
});
