import { describe, expect, it } from "vitest";

import type {
  ArchShape,
  Callback,
  Component,
  Filter,
  LiteralFilter,
  Site,
  ViewEscape,
  ViewFacts,
} from "../../../src/plugin/optimizer/facts.js";
import { foldFilter } from "../../../src/plugin/optimizer/fold.js";
import {
  type CallFilter,
  type EachInlining,
  type EachPass,
  plan,
} from "../../../src/plugin/optimizer/plan.js";
import {
  bailAt,
  eachOverList,
  escapeAt,
  listInlining,
  placed,
  POSITION,
  viewCallback,
  viewEscapes,
} from "./plan-sites.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SHIELD: Component = { name: "Shield", fields: [], relation: false };

/** No Shield: {@link SHIELDED} folds to no row. */
const MOVER_SHAPE: ArchShape = { required: [POSITION], optional: [] };

/** Shield optional: {@link SHIELDED} folds to a matcher. */
const SHIP_SHAPE: ArchShape = { required: [POSITION], optional: [SHIELD] };

/** Shield required: {@link SHIELDED} folds to every row. */
const TOWER_SHAPE: ArchShape = { required: [POSITION, SHIELD], optional: [] };

/** The filter `{ all: [Shield] }`, written in the call. */
const SHIELDED: LiteralFilter = {
  kind: "literal",
  all: [{ node: 51, name: "Shield" }],
  any: [],
  none: [],
};

/** What an inlining evaluates for {@link SHIELDED}, whatever storages the call lists. */
const SHIELDED_CALL: CallFilter = { kind: "literal", elements: SHIELDED.all };

/** The pass over a storage of `shape` whose filter is {@link SHIELDED}. */
function shieldedPass(shape: ArchShape): EachPass {
  return {
    shape,
    filter: { kind: "folded", elements: SHIELDED.all, fold: foldFilter(SHIELDED, shape) },
  };
}

/** What an each call over a list of storages is given. */
interface ListCall {
  readonly shapes: readonly ArchShape[];
  readonly filter?: Filter;
  readonly cb?: Callback;
  readonly views?: readonly ViewFacts[];
}

/** Each call 1 over the storages `call` lists. */
function listEach({ shapes, filter, cb, views }: ListCall): Site {
  const site = eachOverList(shapes, cb ?? viewCallback(), views);
  return placed(filter === undefined ? site : { ...site, filter }, 1, 10);
}

/** The inlining of {@link listEach}'s call filtered by {@link SHIELDED}, over `shapes`. */
function shieldedInlining(...shapes: readonly ArchShape[]): EachInlining {
  const passes = shapes.map((shape) => shieldedPass(shape));
  return { ...listInlining(...passes), filter: SHIELDED_CALL };
}

/** The view facts of a storage the view escapes in at `escapes`. */
function escaping(...escapes: ViewEscape[]): ViewFacts {
  return { uses: [], escapes };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("plan", () => {
  describe("when an each lists its storages in an array literal", () => {
    it.each<{ name: string; call: ListCall; want: EachInlining }>([
      {
        name: "an unfiltered pass per storage, in list order",
        call: { shapes: [SHIP_SHAPE, MOVER_SHAPE] },
        want: listInlining({ shape: SHIP_SHAPE }, { shape: MOVER_SHAPE }),
      },
      {
        name: "a literal filter folded against the shape of each pass",
        call: { shapes: [MOVER_SHAPE, SHIP_SHAPE, TOWER_SHAPE], filter: SHIELDED },
        want: shieldedInlining(MOVER_SHAPE, SHIP_SHAPE, TOWER_SHAPE),
      },
      {
        name: "the elements of a literal filter to evaluate for an empty list",
        call: { shapes: [], filter: SHIELDED },
        want: shieldedInlining(),
      },
      {
        name: "no pass for an empty list, whose callback never sees a view that escapes",
        call: { shapes: [], views: [escaping(escapeAt("key", 3, 7))] },
        want: listInlining(),
      },
    ])("plans one inlining with $name", ({ call, want }) => {
      const result = plan([listEach(call)]);

      expect(result).toStrictEqual({ bails: [], rewrites: [want] });
    });

    describe("when the view escapes in a listed storage", () => {
      it("reports the first in source order: an escape before a field target of an earlier storage", () => {
        const views = [escaping(escapeAt("target", 5, 7)), escaping(escapeAt("key", 3, 7))];

        const result = plan([listEach({ shapes: [MOVER_SHAPE, SHIP_SHAPE], views })]);

        expect(result).toStrictEqual({
          bails: [viewEscapes(1, 10, "line 3, column 7: a key outside the shape")],
          rewrites: [],
        });
      });
    });

    describe("when the callback holds a tagged template", () => {
      const cb = viewCallback({ taggedTemplate: true });

      it.each<{ name: string; call: ListCall }>([
        { name: "two unfiltered passes", call: { shapes: [MOVER_SHAPE, SHIP_SHAPE], cb } },
        {
          name: "a literal filter that leaves two passes with a loop",
          call: { shapes: [SHIP_SHAPE, MOVER_SHAPE, TOWER_SHAPE], filter: SHIELDED, cb },
        },
      ])("bails for $name", ({ call }) => {
        const result = plan([listEach(call)]);

        expect(result).toStrictEqual({
          bails: [bailAt(1, 10, "CALLBACK_TAGGED_TEMPLATE")],
          rewrites: [],
        });
      });

      it("plans the inlining when a literal filter leaves one pass with a loop", () => {
        const result = plan([
          listEach({ shapes: [MOVER_SHAPE, SHIP_SHAPE], filter: SHIELDED, cb }),
        ]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [shieldedInlining(MOVER_SHAPE, SHIP_SHAPE)],
        });
      });
    });
  });
});
