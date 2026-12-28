import { describe, expectTypeOf, it } from "vitest";

import { createWorld, query } from "../../src/ecstatic/index.js";
import { Position, Shield, Stunned } from "./_fixtures.js";

describe("query typing", () => {
  const world = createWorld();

  it("types the comps-array view with required slots", () => {
    query(world, [Position, Stunned], (e) => {
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
      expectTypeOf(e.Stunned).toEqualTypeOf<true>();
    });
  });

  it("types any components as optional", () => {
    query(world, { all: [Position], any: [Shield] }, (e) => {
      expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number } | undefined>();
    });
  });

  it("rejects an assignment to a slot", () => {
    query(world, { all: [Position, Stunned], any: [Shield] }, (e) => {
      // @ts-expect-error a required data slot is read-only — write its fields instead
      e.Position = { x: 1, y: 1 };
      // @ts-expect-error a required tag slot is read-only
      e.Stunned = true;
      // @ts-expect-error an optional slot is read-only — write its fields instead
      e.Shield = { hp: 1 };
    });
  });

  it("requires a non-empty all axis at compile time", () => {
    // @ts-expect-error query requires an all axis
    query(world, { any: [Shield] }, () => {});
    // @ts-expect-error the all axis must be non-empty
    query(world, { all: [] }, () => {});
    // @ts-expect-error the comps array must be non-empty
    query(world, [], () => {});
  });
});
