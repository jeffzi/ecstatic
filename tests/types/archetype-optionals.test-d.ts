import { describe, expectTypeOf, it } from "vitest";

import { Archetype, archetype, type OptionalsOf } from "../../src/ecstatic/index.js";
import { Position, Shield, Stunned } from "./_fixtures.js";

describe("archetype optionals typing", () => {
  it("captures the exact optionals tuple", () => {
    const arch = archetype([Position], [Shield, Stunned]);

    expectTypeOf<OptionalsOf<typeof arch>>().toEqualTypeOf<
      readonly [typeof Shield, typeof Stunned]
    >();
  });

  it("yields the empty tuple for a class that declares no optionals", () => {
    class Bare extends Archetype([Position]) {}

    expectTypeOf<OptionalsOf<Bare>>().toEqualTypeOf<readonly []>();
  });
});
