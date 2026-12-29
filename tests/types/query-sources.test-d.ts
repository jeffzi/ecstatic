import { describe, expectTypeOf, it } from "vitest";

import {
  archetype,
  createWorld,
  querySources,
  register,
  relation,
  spawn,
} from "../../src/ecstatic/index.js";
import { Position, Shield, Stunned } from "./_fixtures.js";

const DataRel = relation("QSTd_Data", [], { weight: 0 });

const world = createWorld();
const simple = register(world, archetype([Position]));
const target = spawn(simple);

describe("querySources view typing", () => {
  it("types the relation as present with its data fields accessible", () => {
    querySources(world, DataRel, target, (view) => {
      expectTypeOf(view.QSTd_Data.weight).toEqualTypeOf<number>();
    });
  });

  it("narrows filter axes like query: all promotes, any stays optional", () => {
    querySources(world, DataRel, target, { all: [Shield], any: [Stunned] }, (view) => {
      expectTypeOf(view.Shield.hp).toEqualTypeOf<number>();
      expectTypeOf(view.Stunned).toEqualTypeOf<true | undefined>();
    });
  });

  it("accepts a filter with only none (no all axis)", () => {
    querySources(world, DataRel, target, { none: [Stunned] }, (view) => {
      expectTypeOf(view.QSTd_Data.weight).toEqualTypeOf<number>();
    });
  });

  it("keeps any components optional in a filter without an all axis", () => {
    querySources(world, DataRel, target, { any: [Shield], none: [Stunned] }, (view) => {
      expectTypeOf(view.Shield).toEqualTypeOf<{ hp: number } | undefined>();
    });
  });

  it("accepts the component-array shorthand as {all}", () => {
    querySources(world, DataRel, target, [Shield], (view) => {
      expectTypeOf(view.Shield.hp).toEqualTypeOf<number>();
    });
  });

  it("rejects an assignment to a slot", () => {
    querySources(world, DataRel, target, [Shield], (view) => {
      // @ts-expect-error the relation's slot is read-only — write its fields instead
      view.QSTd_Data = { weight: 1 };
      // @ts-expect-error a required data slot is read-only — write its fields instead
      view.Shield = { hp: 1 };
    });
  });
});
