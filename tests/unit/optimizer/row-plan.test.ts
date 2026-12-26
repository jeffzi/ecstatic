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
} from "../../../src/plugin/optimizer/facts.js";
import {
  type Bail,
  type EachInlining,
  type Mode,
  plan,
} from "../../../src/plugin/optimizer/plan.js";
import {
  bailAt,
  eachOver,
  inliningOver,
  keptCallback,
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

// ---------------------------------------------------------------------------
// Row call builders
// ---------------------------------------------------------------------------

/** What a row call reports beside its op and operands. */
type RowTraits = Pick<RowCall, "node" | "form" | "handle" | "context" | "nested" | "ndebugBound">;

/** A storage-form row call at node 5, in no nested function, unless overridden. */
function rowCall(operands: RowOperands, traits: Partial<RowTraits> = {}): RowCall {
  return {
    node: 5,
    form: "storage",
    handle: 90,
    context: "expression-statement",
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
  return { node: 92, component: component(owner), name };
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
  return {
    ...placed(statement(call.op, undefined), call.node, offsetOf(call.node)),
    context: call.context,
  };
}

/** The bail of `call` for `reason`. */
function rowBail(call: RowCall, reason: Reason): Bail {
  return bailAt(call.node, offsetOf(call.node), reason, call.op);
}

/** An each call over the guard shape with ID `call`, holding `nested`. */
function guardEach(call: NodeID, cb: Callback, ...nested: Site[]): Site {
  return placed(eachOver(GUARD_SHAPE, cb), call, offsetOf(call), ...nested);
}

/** Each call 1, whose callback reports `calls` and holds a site for each, with `traits` applied. */
function loopOver(calls: readonly RowCall[], traits: Partial<Callback> = {}): Site {
  return guardEach(1, viewCallback({ rowCalls: calls, ...traits }), ...calls.map(siteOf));
}

/** The inlining of the each call `call` over the guard shape, with no in-loop call to rewrite. */
function guardInlining(call: NodeID, mode: Mode = "hoisted"): EachInlining {
  return { ...inliningOver(GUARD_SHAPE, call, offsetOf(call)), mode };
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
            rewrites: [{ ...guardInlining(1), rowCalls: [{ call, fields }] }],
          });
        },
      );

      it.each<ListedCase & { traits?: Partial<RowTraits> }>([
        {
          name: "a call whose value is used",
          operands: hasOf("Shield"),
          traits: { context: "other-expression" },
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
      ])("lists $name", ({ operands, traits, fields }) => {
        const call = rowCall(operands, traits);

        const result = plan([loopOver([call])]);

        expect(result).toStrictEqual({
          bails: [],
          rewrites: [{ ...guardInlining(1), rowCalls: [{ call, fields }] }],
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
            {
              ...guardInlining(1),
              rowCalls: [
                { call: read, fields: [X] },
                { call: written, fields: [X] },
              ],
            },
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
          rewrites: [{ ...guardInlining(1), rowCalls: [{ call: written, fields: [X] }] }],
        });
      });
    });

    describe("when the shape or the form of the call has no rewrite", () => {
      const excluded: readonly {
        name: string;
        operands: RowOperands;
        traits?: Partial<RowTraits>;
        want?: Reason;
      }[] = [
        { name: "has of a required component", operands: hasOf("Position") },
        {
          name: "has of an array with a required component",
          operands: arrayOf("has", "Shield", "Position"),
        },
        {
          name: "hasAny of an array with an absent component",
          operands: arrayOf("hasAny", "Shield", "Velocity"),
        },
        { name: "enable of a required component", operands: enableOf("Position") },
        { name: "enable of a relation", operands: enableOf("Likes") },
        { name: "get of a required component, in storage form", operands: getOf("Position", "x") },
        {
          name: "get of an absent component",
          operands: getOf("Velocity", "x"),
          traits: { form: "world" },
        },
        {
          name: "get of an absent field",
          operands: getOf("Position", "y"),
          traits: { form: "world" },
        },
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
        {
          name: "a call whose value is used",
          operands: hasOf("Position"),
          traits: { context: "other-expression" },
          want: "NOT_STATEMENT",
        },
      ];

      it.each(excluded)(
        "keeps the runtime call and its bail: $name",
        ({ operands, traits, want = "OP_NOT_REWRITTEN" }) => {
          const call = rowCall(operands, traits);

          const result = plan([loopOver([call])]);

          expect(result).toStrictEqual({
            bails: [rowBail(call, want)],
            rewrites: [guardInlining(1, "hoisted")],
          });
        },
      );

      it.each<{ name: string; call: RowCall }>([
        {
          name: "a call where NDEBUG is declared in scope",
          call: rowCall(hasOf("Shield"), { ndebugBound: true }),
        },
        { name: "has of a required component", call: rowCall(hasOf("Position")) },
        {
          name: "get of a required component, in storage form",
          call: rowCall(getOf("Position", "x")),
        },
      ])("reports the missing rewrite, not the hazard point in the body: $name", ({ call }) => {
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
          name: "a hazard point, the call's value used",
          call: rowCall(hasOf("Shield"), { context: "other-expression" }),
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
          rewrites: [{ ...guardInlining(2), rowCalls: [{ call: own, fields: [] }] }],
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
          rewrites: [{ ...guardInlining(1), rowCalls: [{ call: direct, fields: [] }] }],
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
