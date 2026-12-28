import { describe, expectTypeOf, it } from "vitest";

import { archetype, createWorld, each, register, relation } from "../../../src/ecstatic/index.js";
import { Position } from "../_fixtures.js";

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
});
