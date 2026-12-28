import { describe, expectTypeOf, it } from "vitest";

import { archetype, createWorld, each, register } from "../../../src/ecstatic/index.js";
import { OnFire, Position, Shield } from "../_fixtures.js";

describe("view optionals typing", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position, OnFire], [Shield]));

  it("types an optional data component as its fields record or undefined", () => {
    each(storage, (e) => {
      expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number } | undefined>();
    });
  });

  it("types a required tag as literal true", () => {
    each(storage, (e) => {
      expectTypeOf(e.OnFire).toEqualTypeOf<true>();
    });
  });
});
