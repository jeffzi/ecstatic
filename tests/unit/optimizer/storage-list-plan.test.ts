import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  ArchShape,
  Callback,
  Component,
  EscapeKind,
  Filter,
  LiteralFilter,
  NodeID,
  NonLiteralFilter,
  QueryTarget,
  Return,
  Site,
  SpawnTarget,
  ViewEscape,
  ViewFacts,
} from "../../../src/plugin/optimizer/facts.js";
import { foldFilter } from "../../../src/plugin/optimizer/fold.js";
import {
  type Bail,
  type CallFilter,
  type EachInlining,
  type EachPass,
  type Mode,
  plan,
  type RuntimePlannedFilter,
} from "../../../src/plugin/optimizer/plan.js";
import { CASE_PRELUDE, eachRewrites, EmitProject } from "./emit/emit-project.js";
import {
  bailAt,
  eachOver,
  eachOverList,
  inliningOver,
  listInliningOver,
  placed,
  queryOver,
  viewCallback,
} from "./plan-sites.js";
import { closeProject, SPAWN_TIMEOUT_MS } from "./project.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const POSITION: Component = {
  name: "Position",
  fields: [{ name: "x", kind: "number" }],
  relation: false,
};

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

/** A filter held in a binding of a form an inlined loop can dispatch on. */
const BOUND: NonLiteralFilter = { kind: "non-literal", node: 50, form: "object" };

/** What an inlining evaluates for {@link SHIELDED}, whatever storages the call lists. */
const SHIELDED_CALL: CallFilter = { kind: "literal", elements: SHIELDED.all };

/** What an inlining evaluates for {@link BOUND}, and each of its passes resolves at runtime. */
const BOUND_CALL: RuntimePlannedFilter = { kind: "runtime", node: BOUND.node, form: "object" };

/** The target `[Position]` over module-level constants. */
const POSITIONS: QueryTarget = { hoistable: true, components: [{ ...POSITION, axis: "all" }] };

/** The pass over a storage of `shape` whose filter is {@link SHIELDED}. */
function shieldedPass(shape: ArchShape): EachPass {
  return {
    shape,
    filter: { kind: "folded", elements: SHIELDED.all, fold: foldFilter(SHIELDED, shape) },
  };
}

/** The pass over a storage of `shape` whose filter is {@link BOUND}. */
function boundPass(shape: ArchShape): EachPass {
  return { shape, filter: BOUND_CALL };
}

/** What an each call over a list of storages is given. */
interface ListCall {
  readonly shapes: readonly ArchShape[];
  readonly filter?: Filter;
  readonly cb?: Callback;
  readonly views?: readonly ViewFacts[];
}

/** Each call 1 over the storages `call` lists, holding `nested`. */
function listEach({ shapes, filter, cb, views }: ListCall, ...nested: Site[]): Site {
  const site = eachOverList(shapes, cb ?? viewCallback(), views);
  return placed(filter === undefined ? site : { ...site, filter }, 1, 10, ...nested);
}

/** The hoisted inlining of {@link listEach}'s call with `passes`. */
function listInlining(...passes: readonly EachPass[]): EachInlining {
  return listInliningOver(passes, 1, 10);
}

/** {@link listInlining} for a call that filters its storages by `filter`. */
function filteredListInlining(filter: CallFilter, ...passes: readonly EachPass[]): EachInlining {
  return { ...listInlining(...passes), filter };
}

/** An escape of `kind` at `line`, column 7, of main.ts. */
function escapeAt(kind: Exclude<EscapeKind, "nested-loop">, line: number): ViewEscape {
  return { kind, node: 0, pos: { file: "main.ts", offset: line * 100, line, column: 7 } };
}

/** The view facts of a storage the view escapes in at `escapes`. */
function escaping(...escapes: ViewEscape[]): ViewFacts {
  return { uses: [], escapes };
}

/** The VIEW_ESCAPES bail of the each call `call` at `offset`, whose message names `detail`. */
function viewEscapes(call: NodeID, offset: number, detail: string): Bail {
  return { ...bailAt(call, offset, "VIEW_ESCAPES"), detail };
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
        want: filteredListInlining(
          SHIELDED_CALL,
          shieldedPass(MOVER_SHAPE),
          shieldedPass(SHIP_SHAPE),
          shieldedPass(TOWER_SHAPE),
        ),
      },
      {
        name: "any other filter resolved at runtime in each pass",
        call: { shapes: [MOVER_SHAPE, SHIP_SHAPE], filter: BOUND },
        want: filteredListInlining(BOUND_CALL, boundPass(MOVER_SHAPE), boundPass(SHIP_SHAPE)),
      },
      {
        name: "the elements of a literal filter to evaluate for an empty list",
        call: { shapes: [], filter: SHIELDED },
        want: filteredListInlining(SHIELDED_CALL),
      },
      {
        name: "any other filter to evaluate for an empty list",
        call: { shapes: [], filter: BOUND },
        want: filteredListInlining(BOUND_CALL),
      },
      {
        name: "one pass for a list of one storage",
        call: { shapes: [SHIP_SHAPE] },
        want: listInlining({ shape: SHIP_SHAPE }),
      },
      {
        name: "no pass for an empty list, whose callback never sees a view that escapes",
        call: { shapes: [], views: [escaping(escapeAt("key", 3))] },
        want: listInlining(),
      },
    ])("plans one inlining with $name", ({ call, want }) => {
      const result = plan([listEach(call)]);

      expect(result).toStrictEqual({ bails: [], rewrites: [want] });
    });

    describe("when choosing the mode of the call", () => {
      const returns: Return[] = [{ node: 11, nested: false }];
      const spawnTargets: SpawnTarget[] = [{ node: 31, key: "c5:Other{1:y=n}|" }];

      it.each<{ name: string; hazards: NodeID[]; mode: Mode; guarded: SpawnTarget[] }>([
        { name: "hoisted without a hazard", hazards: [], mode: "hoisted", guarded: spawnTargets },
        { name: "realloc-safe with a hazard", hazards: [7], mode: "realloc-safe", guarded: [] },
      ])("shares it and the body's facts among the passes: $name", ({ hazards, mode, guarded }) => {
        const cb = viewCallback({ returns, varDecls: [21], spawnTargets, hazards });

        const result = plan([listEach({ shapes: [MOVER_SHAPE, SHIP_SHAPE], cb })]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [
            {
              ...listInlining({ shape: MOVER_SHAPE }, { shape: SHIP_SHAPE }),
              mode,
              continues: returns,
              varToLet: [21],
              spawnTargets: guarded,
            },
          ],
        });
      });
    });

    describe("when the view escapes in a listed storage", () => {
      it.each<{ name: string; views: ViewFacts[]; want: Bail }>([
        {
          name: "a use that escapes in the last storage alone",
          views: [escaping(), escaping(escapeAt("key", 3))],
          want: viewEscapes(1, 10, "line 3, column 7: a key outside the shape"),
        },
        {
          name: "a use that escapes in every storage, named once",
          views: [escaping(escapeAt("view", 4)), escaping(escapeAt("view", 4))],
          want: viewEscapes(1, 10, "line 4, column 7: the view as a value"),
        },
        {
          name: "an escape before a field target of an earlier storage",
          views: [escaping(escapeAt("target", 5)), escaping(escapeAt("key", 3))],
          want: viewEscapes(1, 10, "line 3, column 7: a key outside the shape"),
        },
        {
          name: "a field target before an escape of an earlier storage",
          views: [escaping(escapeAt("view", 5)), escaping(escapeAt("target", 3))],
          want: bailAt(1, 10, "UNSUPPORTED_ASSIGNMENT"),
        },
      ])("reports the first in source order: $name", ({ views, want }) => {
        const result = plan([listEach({ shapes: [MOVER_SHAPE, SHIP_SHAPE], views })]);

        expect(result).toStrictEqual({ bails: [want], rewrites: [] });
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
        {
          name: "a filter resolved at runtime over one storage",
          call: { shapes: [SHIP_SHAPE], filter: BOUND, cb },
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
          rewrites: [
            filteredListInlining(
              SHIELDED_CALL,
              shieldedPass(MOVER_SHAPE),
              shieldedPass(SHIP_SHAPE),
            ),
          ],
        });
      });
    });

    it.each<{ name: string; call: Omit<ListCall, "shapes">; want: Bail }>([
      {
        name: "NDEBUG declared in scope, before a tagged template",
        call: { cb: viewCallback({ ndebugBound: true, taggedTemplate: true }) },
        want: bailAt(1, 10, "NDEBUG_BOUND"),
      },
      {
        name: "a filter form with no rewrite, before NDEBUG declared in scope",
        call: {
          cb: viewCallback({ ndebugBound: true }),
          filter: { ...BOUND, form: "unsupported" },
        },
        want: bailAt(1, 10, "OP_NOT_REWRITTEN"),
      },
    ])("keeps the runtime call for $name", ({ call, want }) => {
      const result = plan([listEach({ ...call, shapes: [MOVER_SHAPE, SHIP_SHAPE] })]);

      expect(result).toStrictEqual({ bails: [want], rewrites: [] });
    });

    describe("when loops nest", () => {
      const shapes = [MOVER_SHAPE, SHIP_SHAPE];
      const unfiltered = {
        list: listEach({ shapes }),
        inlined: listInlining({ shape: MOVER_SHAPE }, { shape: SHIP_SHAPE }),
      };
      const literal = {
        list: listEach({ shapes, filter: SHIELDED }),
        inlined: filteredListInlining(
          SHIELDED_CALL,
          shieldedPass(MOVER_SHAPE),
          shieldedPass(SHIP_SHAPE),
        ),
      };
      const bound = {
        list: listEach({ shapes, filter: BOUND }),
        inlined: filteredListInlining(BOUND_CALL, boundPass(MOVER_SHAPE), boundPass(SHIP_SHAPE)),
      };
      const { node, pos } = escapeAt("view", 3);
      const alone = eachOver(MOVER_SHAPE, viewCallback());
      const reading = viewCallback({
        views: [escaping({ kind: "nested-loop", loop: 1, node, pos })],
      });

      it.each([
        { op: "each", outer: alone, inner: unfiltered, name: "an unfiltered list" },
        { op: "each", outer: alone, inner: literal, name: "a list with a literal filter" },
        {
          op: "each",
          outer: eachOver(MOVER_SHAPE, reading),
          inner: unfiltered,
          name: "an unfiltered list whose callback reads the outer view",
        },
        {
          op: "each",
          outer: eachOver(MOVER_SHAPE, reading),
          inner: bound,
          name: "a list with any other filter whose callback reads the outer view",
        },
        {
          op: "query",
          outer: queryOver(POSITIONS, reading),
          inner: literal,
          name: "a list with a literal filter whose callback reads the outer view",
        },
      ] as const)("keeps the runtime call of the $op around $name", ({ op, outer, inner }) => {
        const result = plan([placed(outer, 0, 5, inner.list)]);

        expect(result).toStrictEqual({
          bails: [bailAt(0, 5, "OP_NOT_REWRITTEN", op)],
          rewrites: [inner.inlined],
        });
      });

      it("keeps the runtime call of a list that holds an inlined each", () => {
        const inner = placed(eachOver(MOVER_SHAPE, viewCallback()), 2, 30);

        const result = plan([listEach({ shapes: [MOVER_SHAPE, SHIP_SHAPE] }, inner)]);

        expect(result).toStrictEqual({
          bails: [bailAt(1, 10, "OP_NOT_REWRITTEN")],
          rewrites: [inliningOver(MOVER_SHAPE, 2, 30)],
        });
      });
    });
  });

  describe("when the sites come from the analysis of a list of storages", () => {
    let project: EmitProject;

    beforeAll(async () => {
      project = await EmitProject.open();
    }, SPAWN_TIMEOUT_MS);

    afterAll(() => closeProject(project.session));

    /** The each rewrites planned for a call listing a Mover, then a Guarded storage, running `body`. */
    async function listed(body: string): Promise<EachInlining[]> {
      const planned = await project.planned(`${CASE_PRELUDE}
const { world, storage } = guarded();
const movers = register(world, Mover);
const statues = register(world, Statue);
each([movers, storage], (e) => {
    ${body}
});
`);
      return eachRewrites(planned);
    }

    it.each<{ name: string; body: string; want: Mode }>([
      { name: "the last listed storage", body: "spawn(storage);", want: "realloc-safe" },
      { name: "a storage of no listed shape", body: "spawn(statues);", want: "hoisted" },
    ])("plans a body that spawns into $name as $want", async ({ body, want }) => {
      const rewrites = await listed(body);

      expect(rewrites.map(({ mode }) => mode)).toStrictEqual([want]);
    });

    it("rewrites a storage-form call in the pass over the storage it names", async () => {
      const rewrites = await listed("has(storage, e.id, Shield);");

      expect(
        rewrites.map(({ passes }) =>
          passes.map(({ rowCalls = [] }) => rowCalls.map(({ call }) => call.op)),
        ),
      ).toStrictEqual([[[], ["has"]]]);
    });
  });
});
