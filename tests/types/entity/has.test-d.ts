import { describe, expectTypeOf, it } from "vitest";

import {
  archetype,
  createWorld,
  enable,
  has,
  hasAny,
  register,
  spawn,
} from "../../../src/ecstatic/index.js";
import { Health, Position, Shield, Stunned } from "../_fixtures.js";

describe("has/hasAny typing", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Shield, Stunned]));
  const id = spawn(storage);

  it("accepts optional components in both positional and array forms", () => {
    expectTypeOf(has(storage, id, Shield)).toEqualTypeOf<boolean>();
    expectTypeOf(has(storage, id, [Shield, Stunned])).toEqualTypeOf<boolean>();
    expectTypeOf(hasAny(storage, id, [Shield, Stunned])).toEqualTypeOf<boolean>();
  });

  it("rejects components that are not optionals of the archetype", () => {
    // @ts-expect-error Position is required, not optional
    has(storage, id, Position);
    // @ts-expect-error Position is required, not optional
    has(storage, id, [Position]);
    // @ts-expect-error Health is not on this archetype
    hasAny(storage, id, [Health]);
  });

  it("rejects the empty tuple", () => {
    // @ts-expect-error at least one component is required
    has(storage, id, []);
    // @ts-expect-error at least one component is required
    hasAny(storage, id, []);
  });

  it("keeps the storage usable inside a has() guard", () => {
    if (has(storage, id, Shield)) {
      // The guard intersects phantom promotion slots; the storage stays usable
      // and enable/disable still validate against the archetype's optionals.
      enable(storage, id, Shield, { hp: 1 });
      // @ts-expect-error Position stays required, not optional, inside the guard
      enable(storage, id, Position);
    }
  });
});
