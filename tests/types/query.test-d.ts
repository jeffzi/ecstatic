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

  it("requires a non-empty all axis at compile time", () => {
    // @ts-expect-error query requires an all axis
    query(world, { any: [Shield] }, () => {});
    // @ts-expect-error the all axis must be non-empty
    query(world, { all: [] }, () => {});
    // @ts-expect-error the comps array must be non-empty
    query(world, [], () => {});
  });
});
