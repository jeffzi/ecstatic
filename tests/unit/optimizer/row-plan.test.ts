import { describe, expect, it } from "vitest";

import type {
  ArchShape,
  Callback,
  Field,
  NodeID,
  Reason,
  RowCall,
  RowComponent,
  RowField,
  RowOperands,
  Site,
} from "../../../src/plugin/optimizer/facts.js";
import { type EachInlining, plan, type PlanResult } from "../../../src/plugin/optimizer/plan.js";
import {
  at,
  bailAt,
  callback,
  keptCallback,
  placed,
  statement,
  viewCallback,
} from "./plan-sites.js";

const X: Field = { name: "x", kind: "number" };

const HP: Field = { name: "hp", kind: "number" };

const ACTIVE: Field = { name: "active", kind: "boolean" };

const ORDER: Field = { name: "order", kind: "number" };

/** The `target` field of the Turret component, which is no relation. */
const AIM: Field = { name: "target", kind: "plain" };

/** Position and the relation ChildOf required; Shield, Stunned, Turret, and the relation Likes optional. */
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

/** What a row call reports beside its op and operands. */
type RowTraits = Pick<
  RowCall,
  "node" | "form" | "handle" | "context" | "hazardBefore" | "repeats" | "nested" | "ndebugBound"
>;

/** A storage-form row call at node 5 that runs once per row, no hazard point before it, unless overridden. */
function rowCall(operands: RowOperands, traits: Partial<RowTraits> = {}): RowCall {
  return {
    node: 5,
    form: "storage",
    handle: 90,
    context: "expression-statement",
    hazardBefore: false,
    repeats: false,
    nested: false,
    ndebugBound: false,
    ...operands,
    ...traits,
  };
}

/** The component argument naming `name`. */
function component(name: string): RowComponent {
  return { node: 91, name };
}

/** The field argument `owner.name`. */
function field(owner: string, name: string): RowField {
  return { node: 92, component: component(owner), name };
}

const DESPAWN: RowOperands = { op: "despawn" };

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

/** The site of `call`, at ten times its node ID. */
function siteOf(call: RowCall): Site {
  return {
    ...placed(statement(call.op, undefined), call.node, call.node * 10),
    context: call.context,
  };
}

/** The bail of `call` for `reason`. */
function rowBail(call: RowCall, reason: Reason): PlanResult["bails"][number] {
  return bailAt(call.node, call.node * 10, reason, call.op);
}

/** An each call over the guard shape with ID `call`, at ten times its ID, holding `nested`. */
function guardEach(call: NodeID, cb: Callback, ...nested: Site[]): Site {
  return { ...placed(statement("each", cb), call, call * 10, ...nested), shapes: [GUARD_SHAPE] };
}

/** Each call 1, whose callback reports `calls` and holds a site for each, with `traits` applied. */
function loopOver(calls: readonly RowCall[], traits: Partial<Callback> = {}): Site {
  return guardEach(1, viewCallback({ rowCalls: calls, ...traits }), ...calls.map(siteOf));
}

/** The inlining of the each call `call` over the guard shape, with no in-loop call to rewrite. */
function guardInlining(call: NodeID, mode: EachInlining["mode"] = "hoisted"): EachInlining {
  return {
    call,
    pos: at(call * 10),
    shape: GUARD_SHAPE,
    mode,
    continues: [],
    varToLet: [],
    spawnTargets: [],
  };
}

/** The six ops that change no row, each on operands the guard shape allows, as nodes 11 to 16. */
function rowKeepingCalls(traits: Partial<RowTraits> = {}): RowCall[] {
  return [
    hasOf("Shield"),
    arrayOf("hasAny", "Shield", "Stunned"),
    enableOf("Shield"),
    disableOf("Shield"),
    getOf("Position", "x"),
    setOf("Position", "x"),
  ].map((operands, index) => rowCall(operands, { node: 11 + index, ...traits }));
}

/** A call the plan lists in either form, with the columns it reads or writes. */
interface ListedCase {
  readonly name: string;
  readonly operands: RowOperands;
  readonly fields: readonly Field[];
}

const VARIANTS: readonly ListedCase[] = [
  { name: "has of one component", operands: hasOf("Shield"), fields: [] },
  { name: "has of an array", operands: arrayOf("has", "Shield", "Stunned"), fields: [] },
  { name: "hasAny", operands: arrayOf("hasAny", "Shield", "Stunned"), fields: [] },
  { name: "enable without values", operands: enableOf("Shield"), fields: [] },
  { name: "enable with values", operands: enableOf("Shield", 95), fields: [] },
  { name: "disable", operands: disableOf("Shield"), fields: [] },
  { name: "get of a required component", operands: getOf("Position", "x"), fields: [X] },
  { name: "get of an optional component", operands: getOf("Shield", "active"), fields: [ACTIVE] },
  { name: "set of a required component", operands: setOf("Position", "x"), fields: [X] },
  { name: "set of an optional component", operands: setOf("Shield", "active"), fields: [ACTIVE] },
  {
    name: "set with a record, one column per entry",
    operands: setRecordOf("Shield", "active", "hp", "active"),
    fields: [ACTIVE, HP, ACTIVE],
  },
  { name: "despawn", operands: DESPAWN, fields: [] },
];

describe("plan, when an inlined each holds calls on its current entity", () => {
  describe("when the call is safe to rewrite", () => {
    it.each(
      VARIANTS.flatMap((variant) => [
        { ...variant, form: "storage" as const },
        { ...variant, form: "world" as const },
      ]),
    )("lists it with its columns and no bail: $name, $form form", ({ operands, fields, form }) => {
      const call = rowCall(operands, { form });
      const despawnCalls = call.op === "despawn" ? 1 : 0;

      const result = plan([loopOver([call], { despawnCalls })]);

      expect(result).toStrictEqual({
        bails: [],
        rewrites: [{ ...guardInlining(1), rowCalls: [{ call, fields }] }],
      });
    });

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
        name: "a call that runs more than once per row",
        operands: getOf("Position", "x"),
        traits: { repeats: true },
        fields: [X],
      },
      {
        name: "get of a relation's target, as a number column",
        operands: getOf("Likes", "target"),
        fields: [{ name: "target", kind: "number" }],
      },
      {
        name: "set of a relation's own field",
        operands: setOf("ChildOf", "order"),
        fields: [ORDER],
      },
      {
        name: "set of a field named target on a component that is no relation",
        operands: setOf("Turret", "target"),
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

    it("lists the calls in reported order and leaves the other bails where they stood", () => {
      const written = rowCall(setOf("Position", "x"), { node: 12 });
      const kept = rowCall(hasOf("Position"), { node: 13 });
      const read = rowCall(getOf("Position", "x"), { node: 14 });
      const spawn = (call: NodeID) => placed(statement("spawn", undefined), call, call * 10);
      const loop = guardEach(
        1,
        viewCallback({ rowCalls: [written, kept, read] }),
        ...[read, kept, written].map(siteOf),
        spawn(15),
        spawn(11),
      );

      const result = plan([loop]);

      expect(result).toStrictEqual({
        bails: [
          bailAt(11, 110, "OP_NOT_REWRITTEN", "spawn"),
          rowBail(kept, "OP_NOT_REWRITTEN"),
          bailAt(15, 150, "OP_NOT_REWRITTEN", "spawn"),
        ],
        rewrites: [
          {
            ...guardInlining(1),
            rowCalls: [
              { call: written, fields: [X] },
              { call: read, fields: [X] },
            ],
          },
        ],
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
      { name: "has of an absent component", operands: hasOf("Velocity") },
      {
        name: "has of an array with a required component",
        operands: arrayOf("has", "Shield", "Position"),
      },
      {
        name: "hasAny of an array with an absent component",
        operands: arrayOf("hasAny", "Shield", "Velocity"),
      },
      { name: "enable of a required component", operands: enableOf("Position") },
      { name: "disable of an absent component", operands: disableOf("Velocity") },
      { name: "enable of a relation", operands: enableOf("Likes") },
      { name: "disable of a relation", operands: disableOf("Likes") },
      { name: "get of an absent component", operands: getOf("Velocity", "x") },
      { name: "get of an absent field", operands: getOf("Position", "y") },
      { name: "set of an absent component", operands: setOf("Velocity", "x") },
      { name: "set of an absent field", operands: setOf("Position", "y") },
      {
        name: "set of an absent component with an empty record",
        operands: setRecordOf("Velocity"),
      },
      { name: "set with an absent field", operands: setRecordOf("Shield", "hp", "y") },
      { name: "set of a relation's target", operands: setOf("ChildOf", "target") },
      {
        name: "set with a relation's target",
        operands: setRecordOf("ChildOf", "order", "target"),
      },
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

    it.each(
      excluded.flatMap((row) => [
        { ...row, body: "a safe body", hazards: [] },
        { ...row, body: "a body with a hazard point", hazards: [7] },
      ]),
    )(
      "keeps its silent reason in $body: $name",
      ({ operands, traits, hazards, want = "OP_NOT_REWRITTEN" }) => {
        const call = rowCall(operands, traits);

        const result = plan([loopOver([call], { hazards })]);

        expect(result).toStrictEqual({
          bails: [rowBail(call, want)],
          rewrites: [guardInlining(1, hazards.length > 0 ? "realloc-safe" : "hoisted")],
        });
      },
    );

    it("keeps the silent reason of a call the callback does not report", () => {
      const unreported = rowCall(enableOf("Shield"));

      const result = plan([guardEach(1, viewCallback(), siteOf(unreported))]);

      expect(result).toStrictEqual({
        bails: [rowBail(unreported, "OP_NOT_REWRITTEN")],
        rewrites: [guardInlining(1)],
      });
    });
  });

  describe("when the entity can have left its row", () => {
    it.each<{
      name: string;
      calls: readonly RowCall[];
      traits: Partial<Callback>;
      mode?: EachInlining["mode"];
    }>([
      {
        name: "every op but despawn beside a hazard point, wherever it runs",
        calls: rowKeepingCalls(),
        traits: { hazards: [7] },
        mode: "realloc-safe",
      },
      {
        name: "every op but despawn beside a call that removes entities",
        calls: rowKeepingCalls(),
        traits: { despawnCalls: 1 },
      },
      {
        name: "every op but despawn in a nested function",
        calls: rowKeepingCalls({ nested: true }),
        traits: {},
      },
      {
        name: "despawn beside another call that removes entities",
        calls: [rowCall(DESPAWN)],
        traits: { despawnCalls: 2 },
      },
      {
        name: "despawn that runs more than once per row",
        calls: [rowCall(DESPAWN, { repeats: true })],
        traits: { despawnCalls: 1 },
      },
      {
        name: "despawn after a hazard point",
        calls: [rowCall(DESPAWN, { hazardBefore: true })],
        traits: { despawnCalls: 1, hazards: [7] },
        mode: "realloc-safe",
      },
      {
        name: "despawn in a nested function",
        calls: [rowCall(DESPAWN, { nested: true })],
        traits: { despawnCalls: 1 },
      },
    ])("bails as unsafe: $name", ({ calls, traits, mode }) => {
      const result = plan([loopOver(calls, traits)]);

      expect(result).toStrictEqual({
        bails: calls.map((call) => rowBail(call, "ELISION_UNSAFE")),
        rewrites: [guardInlining(1, mode)],
      });
    });

    it("lists a despawn that runs before every hazard point", () => {
      const call = rowCall(DESPAWN);

      const result = plan([loopOver([call], { despawnCalls: 1, hazards: [7] })]);

      expect(result).toStrictEqual({
        bails: [],
        rewrites: [{ ...guardInlining(1, "realloc-safe"), rowCalls: [{ call, fields: [] }] }],
      });
    });
  });

  describe("when loops nest", () => {
    const own = rowCall(hasOf("Shield"), { node: 21 });
    const outerCall = rowCall(hasOf("Shield"), { node: 22, nested: true });
    const direct = rowCall(hasOf("Shield"), { node: 31 });
    const outerReports = viewCallback({ rowCalls: [outerCall, direct] });

    it("lists only the inlined inner loop's own calls when the outer one keeps its call", () => {
      const inner = guardEach(2, viewCallback({ rowCalls: [own] }), siteOf(own), siteOf(outerCall));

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

  describe("when the each keeps its runtime call", () => {
    it("bails its in-loop calls as it would without the report", () => {
      const used = rowCall(hasOf("Shield"), { node: 11, context: "other-expression" });
      const unsafe = rowCall(DESPAWN, { node: 12, repeats: true });
      const cb = callback({ async: true, rowCalls: [used, unsafe], despawnCalls: 1 });

      const result = plan([guardEach(1, cb, siteOf(used), siteOf(unsafe))]);

      expect(result).toStrictEqual({
        bails: [
          rowBail(used, "NOT_STATEMENT"),
          rowBail(unsafe, "OP_NOT_REWRITTEN"),
          bailAt(1, 10, "CALLBACK_ASYNC"),
        ],
        rewrites: [],
      });
    });
  });

  describe("when planning the in-loop call throws", () => {
    it("keeps its internal bail and does not list it", () => {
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
