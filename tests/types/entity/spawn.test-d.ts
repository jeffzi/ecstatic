import { describe, expectTypeOf, it } from "vitest";

import {
  Archetype,
  archetype,
  createWorld,
  type EntityId,
  register,
  spawn,
} from "../../../src/ecstatic/index.js";
import { Health, Position, Stunned } from "../_fixtures.js";

describe("spawn", () => {
  it("returns the exact branded EntityId for the archetype", () => {
    const storage = register(createWorld(), archetype([Position, Health]));

    expectTypeOf(spawn(storage)).toEqualTypeOf<
      EntityId<typeof storage extends { readonly archetype: infer A } ? A : never>
    >();
  });

  it("types its overrides as a single flat object for a relation-free archetype", () => {
    class Enemy extends Archetype([Position, Health], [Stunned]) {}

    expectTypeOf<Parameters<typeof spawn<Enemy>>[1]>().toEqualTypeOf<{
      Position?: true | Partial<{ x: number; y: number }>;
      Health?: true | Partial<{ hp: number }>;
      Stunned?: boolean;
    }>();
  });
});
