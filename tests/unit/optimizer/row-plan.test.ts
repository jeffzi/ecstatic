import { describe, expect, it } from "vitest";

import type {
  ArchShape,
  Callback,
  Field,
  NamedComponent,
  NodeID,
  Reason,
  RowCall,
  RowField,
  RowForm,
  RowOperands,
  Site,
  StmtContext,
} from "../../../src/plugin/optimizer/facts.js";
import {
  type Bail,
  type EachInlining,
  type EachPass,
  type Mode,
  plan,
  type PlannedRowCall,
} from "../../../src/plugin/optimizer/plan.js";
import {
  bailAt,
  eachOver,
  eachOverList,
  inliningOver,
  keptCallback,
  listInliningOver,
  placed,
  statement,
  viewCallback,
} from "./plan-sites.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const X: Field = { name: "x", kind: "number" };

const HP: Field = { name: "hp", kind: "number" };

const ACTIVE: Field = { name: "active", kind: "boolean" };

const ORDER: Field = { name: "order", kind: "number" };

/** The `target` field of the Turret component, which is no relation. */
const AIM: Field = { name: "target", kind: "plain" };

const GUARD_SHAPE: ArchShape = {
  required: [
    { name: "Position", fields: [X], relation: false },
    { name: "ChildOf", fields: [ORDER], relation: true },
  ],
  optional: [
    { name: "Shield", fields: [HP, ACTIVE], relation: false },
    { name: "Stunned", fields: [], relation: false },
    { name: "Turret", fields: [AIM], relation: false },
    { name: "Likes", fields: [], relation: true },
  ],
};

/** Shield optional, as in the guard shape, but holding a boolean `hp`. */
const TOGGLE_SHAPE: ArchShape = {
  required: [],
  optional: [
    { name: "Shield", fields: [{ name: "hp", kind: "boolean" }], relation: false },
    { name: "Stunned", fields: [], relation: false },
  ],
};

/** Position required, and no Shield. */
const BARE_SHAPE: ArchShape = {
  required: [{ name: "Position", fields: [X], relation: false }],
  optional: [],
};

// ---------------------------------------------------------------------------
// Row call builders
// ---------------------------------------------------------------------------

/** What a row call reports beside its op and operands. */
type RowTraits = Pick<RowCall, "node" | "form" | "elements" | "handle" | "nested" | "ndebugBound">;

/** A storage-form row call at node 5, in no nested function, unless overridden. */
function rowCall(operands: RowOperands, traits: Partial<RowTraits> = {}): RowCall {
  return {
    node: 5,
    form: "storage",
    elements: [0],
    handle: 90,
    nested: false,
    ndebugBound: false,
    ...operands,
    ...traits,
  };
}

/** The component argument naming `name`. */
function component(name: string): NamedComponent {
  return { node: 91, name };
}

/** The field argument `owner.name`. */
function field(owner: string, name: string): RowField {
  return { component: component(owner), name };
}

/** `has` of the one component `name`. */
function hasOf(name: string): RowOperands {
  return { op: "has", argument: "component", components: [component(name)] };
}

/** `op` of the array of components `names`. */
function arrayOf(op: "has" | "hasAny", ...names: string[]): RowOperands {
  return { op, argument: "array", components: names.map(component) };
}

/** `enable` of `name`, with a values argument when `values` is its node. */
function enableOf(name: string, values?: NodeID): RowOperands {
  return { op: "enable", component: component(name), values };
}

/** `disable` of `name`. */
function disableOf(name: string): RowOperands {
  return { op: "disable", component: component(name) };
}

/** `get` of the field `owner.name`. */
function getOf(owner: string, name: string): RowOperands {
  return { op: "get", field: field(owner, name) };
}

/** `set` of the field `owner.name`. */
function setOf(owner: string, name: string): RowOperands {
  return { op: "set", argument: "field", field: field(owner, name), value: 93 };
}

/** `set` of `owner` with a record of the keys `names`. */
function setRecordOf(owner: string, ...names: string[]): RowOperands {
  return {
    op: "set",
    argument: "record",
    component: component(owner),
    entries: names.map((name) => ({ name, value: 94 })),
  };
}

// ---------------------------------------------------------------------------
// Site and expected result builders
// ---------------------------------------------------------------------------

/** The source offset of `call`: a test call sits at ten times its node ID. */
function offsetOf(call: NodeID): number {
  return call * 10;
}

/** The site of `call`. */
function siteOf(call: RowCall): Site {
  return placed(statement(call.op, undefined), call.node, offsetOf(call.node));
}

/** The bail of `call` for `reason`. */
function rowBail(call: RowCall, reason: Reason): Bail {
  return bailAt(call.node, offsetOf(call.node), reason, call.op);
}

/** An each call over the guard shape with ID `call`, holding `nested`. */
function guardEach(call: NodeID, cb: Callback, ...nested: Site[]): Site {
  return placed(eachOver(GUARD_SHAPE, cb), call, offsetOf(call), ...nested);
}

/** Each call 1, with `traits`, holding a site in `context` for each of `calls`. */
function loopOver(
  calls: readonly RowCall[],
  traits: Partial<Callback> = {},
  context: StmtContext = "expression-statement",
): Site {
  const sites = calls.map((call) => ({ ...siteOf(call), context }));
  return guardEach(1, viewCallback({ rowCalls: calls, ...traits }), ...sites);
}

/** The inlining of the each call `call` over the guard shape, with no in-loop call to rewrite. */
function guardInlining(call: NodeID, mode: Mode = "hoisted"): EachInlining {
  return { ...inliningOver(GUARD_SHAPE, call, offsetOf(call)), mode };
}

/** The hoisted inlining of the each call `call` over the guard shape, rewriting `rowCalls`. */
function elidingLoop(call: NodeID, rowCalls: readonly PlannedRowCall[]): EachInlining {
  return { ...guardInlining(call), passes: [{ shape: GUARD_SHAPE, rowCalls }] };
}

/** Each call 1 over storages of `shapes` listed in an array literal, whose callback makes `call`. */
function listLoop(
  shapes: readonly ArchShape[],
  call: RowCall,
  traits: Partial<Callback> = {},
): Site {
  const cb = viewCallback({ rowCalls: [call], ...traits });
  return placed(eachOverList(shapes, cb), 1, offsetOf(1), siteOf(call));
}

/** The inlining of {@link listLoop}'s each call with `passes`. */
function listInlining(...passes: readonly EachPass[]): EachInlining {
  return listInliningOver(passes, 1, offsetOf(1));
}

// ---------------------------------------------------------------------------
// Case tables
// ---------------------------------------------------------------------------

/** A call the plan lists, with the columns it reads or writes. */
interface ListedCase {
  readonly name: string;
  readonly operands: RowOperands;
  readonly fields: readonly Field[];
}

/** The variants the plan lists in either form. */
const VARIANTS: readonly ListedCase[] = [
  { name: "has of one component", operands: hasOf("Shield"), fields: [] },
  { name: "has of an array", operands: arrayOf("has", "Shield", "Stunned"), fields: [] },
  { name: "hasAny", operands: arrayOf("hasAny", "Shield", "Stunned"), fields: [] },
  { name: "enable without values", operands: enableOf("Shield"), fields: [] },
  { name: "enable with values", operands: enableOf("Shield", 95), fields: [] },
  { name: "disable", operands: disableOf("Shield"), fields: [] },
  { name: "set of a required component", operands: setOf("Position", "x"), fields: [X] },
  { name: "set of an optional component", operands: setOf("Shield", "active"), fields: [ACTIVE] },
  {
    name: "set with a record, one column per entry",
    operands: setRecordOf("Shield", "active", "hp", "active"),
    fields: [ACTIVE, HP, ACTIVE],
  },
];

/** The variants whose storage form keeps its runtime call. */
const WORLD_ONLY: readonly ListedCase[] = [
  { name: "get of a required component", operands: getOf("Position", "x"), fields: [X] },
  { name: "get of an optional component", operands: getOf("Shield", "active"), fields: [ACTIVE] },
];

/** `cases`, each to be called in `form`. */
function inForm(form: RowForm, cases: readonly ListedCase[]): (ListedCase & { form: RowForm })[] {
  return cases.map((listed) => ({ ...listed, form }));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("plan", () => {
  describe("when an each holds calls on its current entity", () => {
    describe("when the call is safe to rewrite", () => {
      it.each([...inForm("storage", VARIANTS), ...inForm("world", WORLD_ONLY)])(
        "replaces its bail with a listed rewrite: $name, $form form",
        ({ operands, fields, form }) => {
          const call = rowCall(operands, { form });

          const result = plan([loopOver([call])]);

          expect(result).toStrictEqual({
            bails: [],
            rewrites: [elidingLoop(1, [{ call, fields }])],
          });
        },
      );

      it.each<ListedCase & { traits?: Partial<RowTraits>; context?: StmtContext }>([
        {
          name: "a call whose value is used",
          operands: hasOf("Shield"),
          context: "other-expression",
          fields: [],
        },
        {
          name: "has of an optional relation",
          operands: hasOf("Likes"),
          fields: [],
        },
        {
          name: "get of a relation's target, as a number column",
          operands: getOf("Likes", "target"),
          traits: { form: "world" },
          fields: [{ name: "target", kind: "number" }],
        },
        {
          name: "get of a relation's own field",
          operands: getOf("ChildOf", "order"),
          traits: { form: "world" },
          fields: [ORDER],
        },
        {
          name: "get of a field named target on a component that is no relation",
          operands: getOf("Turret", "target"),
          traits: { form: "world" },
          fields: [AIM],
        },
        {
          name: "set with an empty record",
          operands: setRecordOf("Shield"),
          fields: [],
        },
      ])("lists $name", ({ operands, traits, context, fields }) => {
        const call = rowCall(operands, traits);

        const result = plan([loopOver([call], {}, context)]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [elidingLoop(1, [{ call, fields }])],
        });
      });

      it("lists the calls in reported order", () => {
        const read = rowCall(getOf("Position", "x"), { node: 14, form: "world" });
        const written = rowCall(setOf("Position", "x"), { node: 12 });
        const cb = viewCallback({ rowCalls: [read, written] });

        const result = plan([guardEach(1, cb, ...[written, read].map(siteOf))]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [
            elidingLoop(1, [
              { call: read, fields: [X] },
              { call: written, fields: [X] },
            ]),
          ],
        });
      });

      it("leaves the other bails where they stood", () => {
        const written = rowCall(setOf("Position", "x"), { node: 12 });
        const kept = rowCall(hasOf("Position"), { node: 13 });
        const spawn = (call: NodeID) => placed(statement("spawn", undefined), call, offsetOf(call));
        const cb = viewCallback({ rowCalls: [written, kept] });
        const sites = [...[kept, written].map(siteOf), spawn(15), spawn(11)];

        const result = plan([guardEach(1, cb, ...sites)]);

        expect(result).toStrictEqual({
          bails: [
            bailAt(11, 110, "OP_NOT_REWRITTEN", "spawn"),
            rowBail(kept, "OP_NOT_REWRITTEN"),
            bailAt(15, 150, "OP_NOT_REWRITTEN", "spawn"),
          ],
          rewrites: [elidingLoop(1, [{ call: written, fields: [X] }])],
        });
      });
    });

    describe("when the shape or the form of the call has no rewrite", () => {
      const excluded: readonly {
        name: string;
        operands: RowOperands;
        traits?: Partial<RowTraits>;
      }[] = [
        { name: "has of a required component", operands: hasOf("Position") },
        {
          name: "has of an array with a required component",
          operands: arrayOf("has", "Shield", "Position"),
        },
        { name: "enable of a required component", operands: enableOf("Position") },
        { name: "enable of a relation", operands: enableOf("Likes") },
        { name: "get of a required component, in storage form", operands: getOf("Position", "x") },
        {
          name: "set of an absent component with an empty record",
          operands: setRecordOf("Velocity"),
        },
        { name: "set with an absent field", operands: setRecordOf("Shield", "hp", "y") },
        { name: "set of a relation's target", operands: setOf("ChildOf", "target") },
        {
          name: "a call where NDEBUG is declared in scope",
          operands: hasOf("Shield"),
          traits: { ndebugBound: true },
        },
      ];

      it.each(excluded)("keeps the runtime call and its bail: $name", ({ operands, traits }) => {
        const call = rowCall(operands, traits);

        const result = plan([loopOver([call])]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, "OP_NOT_REWRITTEN")],
          rewrites: [guardInlining(1, "hoisted")],
        });
      });

      it("reports the missing rewrite, not the hazard point in the body", () => {
        const call = rowCall(hasOf("Position"));

        const result = plan([loopOver([call], { hazards: [7] })]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, "OP_NOT_REWRITTEN")],
          rewrites: [guardInlining(1, "realloc-safe")],
        });
      });
    });

    describe("when the entity can have left its row", () => {
      it.each<{
        name: string;
        call: RowCall;
        traits: Partial<Callback>;
        mode?: Mode;
      }>([
        {
          name: "a hazard point",
          call: rowCall(hasOf("Shield")),
          traits: { hazards: [7] },
          mode: "realloc-safe",
        },
        {
          name: "a call that removes entities",
          call: rowCall(hasOf("Shield")),
          traits: { despawnCalls: 1 },
        },
        {
          name: "a nested function",
          call: rowCall(hasOf("Shield"), { nested: true }),
          traits: {},
        },
      ])("bails as unsafe: $name", ({ call, traits, mode }) => {
        const result = plan([loopOver([call], traits)]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, "ELISION_UNSAFE")],
          rewrites: [guardInlining(1, mode)],
        });
      });
    });

    describe("when the each lists several storages", () => {
      it("rewrites a world-form call in each pass whose shape allows it, with that shape's columns", () => {
        const call = rowCall(getOf("Shield", "hp"), { form: "world", elements: [] });

        const result = plan([listLoop([GUARD_SHAPE, BARE_SHAPE, TOGGLE_SHAPE], call)]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [
            listInlining(
              { shape: GUARD_SHAPE, rowCalls: [{ call, fields: [HP] }] },
              { shape: BARE_SHAPE },
              {
                shape: TOGGLE_SHAPE,
                rowCalls: [{ call, fields: [{ name: "hp", kind: "boolean" }] }],
              },
            ),
          ],
        });
      });

      it("rewrites a storage-form call only in the passes over the storage it names", () => {
        const call = rowCall(hasOf("Shield"), { elements: [1, 2] });

        const result = plan([listLoop([TOGGLE_SHAPE, GUARD_SHAPE, GUARD_SHAPE], call)]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [
            listInlining(
              { shape: TOGGLE_SHAPE },
              { shape: GUARD_SHAPE, rowCalls: [{ call, fields: [] }] },
              { shape: GUARD_SHAPE, rowCalls: [{ call, fields: [] }] },
            ),
          ],
        });
      });

      it("keeps the bail of a call that only a storage it does not name could rewrite", () => {
        const call = rowCall(hasOf("Shield"), { elements: [0] });

        const result = plan([listLoop([BARE_SHAPE, GUARD_SHAPE], call)]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, "OP_NOT_REWRITTEN")],
          rewrites: [listInlining({ shape: BARE_SHAPE }, { shape: GUARD_SHAPE })],
        });
      });

      it("bails as unsafe a call that one pass could rewrite but for a removal in the body", () => {
        const call = rowCall(hasOf("Shield"), { form: "world", elements: [] });

        const result = plan([listLoop([BARE_SHAPE, GUARD_SHAPE], call, { despawnCalls: 1 })]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, "ELISION_UNSAFE")],
          rewrites: [listInlining({ shape: BARE_SHAPE }, { shape: GUARD_SHAPE })],
        });
      });
    });

    describe("when loops nest", () => {
      const own = rowCall(hasOf("Shield"), { node: 21 });
      const outerCall = rowCall(hasOf("Shield"), { node: 22, nested: true });
      const direct = rowCall(hasOf("Shield"), { node: 31 });
      const outerReports = viewCallback({ rowCalls: [outerCall, direct] });

      it("lists only the inlined inner loop's own calls when the outer one keeps its call", () => {
        const inner = guardEach(
          2,
          viewCallback({ rowCalls: [own] }),
          siteOf(own),
          siteOf(outerCall),
        );

        const result = plan([guardEach(1, outerReports, inner, siteOf(direct))]);

        expect(result).toStrictEqual({
          bails: [
            rowBail(outerCall, "OP_NOT_REWRITTEN"),
            rowBail(direct, "OP_NOT_REWRITTEN"),
            bailAt(1, 10, "OP_NOT_REWRITTEN"),
          ],
          rewrites: [elidingLoop(2, [{ call: own, fields: [] }])],
        });
      });

      it("settles the inlined outer loop's calls inside the callback of a kept inner one", () => {
        const inner = guardEach(
          2,
          { ...keptCallback(), rowCalls: [own] },
          siteOf(own),
          siteOf(outerCall),
        );

        const result = plan([guardEach(1, outerReports, inner, siteOf(direct))]);

        expect(result).toStrictEqual({
          bails: [
            rowBail(own, "OP_NOT_REWRITTEN"),
            rowBail(outerCall, "ELISION_UNSAFE"),
            bailAt(2, 20, "CALLBACK_PARAMS"),
          ],
          rewrites: [elidingLoop(1, [{ call: direct, fields: [] }])],
        });
      });
    });

    describe("when planning the in-loop call throws", () => {
      it("keeps its internal bail", () => {
        const call = rowCall(hasOf("Shield"));
        const throwing: Site = {
          ...siteOf(call),
          get reasons(): readonly Reason[] {
            throw new Error("reasons unreadable");
          },
        };

        const result = plan([guardEach(1, viewCallback({ rowCalls: [call] }), throwing)]);

        expect(result).toStrictEqual({
          bails: [{ ...rowBail(call, "INTERNAL"), detail: "reasons unreadable" }],
          rewrites: [guardInlining(1)],
        });
      });
    });
  });
});
