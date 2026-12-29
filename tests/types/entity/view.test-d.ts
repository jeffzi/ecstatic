import { describe, expectTypeOf, it } from "vitest";

import { archetype, createWorld, each, register, relation } from "../../../src/ecstatic/index.js";
import { OnFire, Position, Shield } from "../_fixtures.js";

const DataRel = relation("ViewTd_Data", [], { weight: 0 });
const PureRel = relation("ViewTd_Pure");

describe("view — per-entity view type", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position, DataRel, PureRel]));

  it("types a required data component as an object of scalar fields", () => {
    each(storage, (e) => {
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
    });
  });

  it("types a relation as its data fields, without the target", () => {
    each(storage, (e) => {
      expectTypeOf(e.ViewTd_Data).toEqualTypeOf<{ weight: number }>();
    });
  });

  it("types a relation without data fields as literal true", () => {
    each(storage, (e) => {
      expectTypeOf(e.ViewTd_Pure).toEqualTypeOf<true>();
    });
  });

  it("rejects an assignment to a slot", () => {
    const burning = register(world, archetype([Position, OnFire], [Shield]));

    each(burning, (e) => {
      // @ts-expect-error a required data slot is read-only — write its fields instead
      e.Position = { x: 1, y: 1 };
      // @ts-expect-error a required tag slot is read-only
      e.OnFire = true;
      // @ts-expect-error an optional slot is read-only — write its fields instead
      e.Shield = { hp: 1 };
    });
  });
});
