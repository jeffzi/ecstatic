import { describe, expectTypeOf, it } from "vitest";

import { archetype, createWorld, each, register } from "../../../src/ecstatic/index.js";
import { Health, Position, Velocity } from "../_fixtures.js";

describe("each", () => {
  const world = createWorld();
  const players = register(world, archetype([Position, Velocity, Health]));
  const posVel = register(world, archetype([Position, Velocity]));

  it("single storage provides concrete types for components", () => {
    each(players, (e) => {
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
    });
  });

  it("restricts a mixed-archetype array view to common components", () => {
    each([players, posVel], (e) => {
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
      // @ts-expect-error Health is not on all storages in the array
      e.Health;
    });
  });

  it("restricts the view of a union of storages to common components", () => {
    const testFn = (storage: typeof posVel | typeof players) => {
      each(storage, (e) => {
        expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
        // @ts-expect-error Health is not on every storage of the union
        e.Health;
      });
    };

    testFn(posVel);
  });
});
