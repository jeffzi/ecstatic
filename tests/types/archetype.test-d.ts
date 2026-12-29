import { describe, expectTypeOf, it } from "vitest";

import type { ArchetypeDescriptor } from "../../src/ecstatic/archetype.js";
import type { ComponentDescriptor } from "../../src/ecstatic/component.js";
import { archetype, createWorld, register } from "../../src/ecstatic/index.js";
import { Health, Position, Velocity } from "./_fixtures.js";

describe("archetype", () => {
  it("captures the component tuple", () => {
    const arch = archetype([Position, Velocity]);

    expectTypeOf(arch).toEqualTypeOf<
      ArchetypeDescriptor<readonly [typeof Position, typeof Velocity], readonly []>
    >();
  });

  it("exposes read-only component lists when built from mutable array variables", () => {
    const required: ComponentDescriptor[] = [Position];
    const optionals: ComponentDescriptor[] = [Health];

    const arch = archetype(required, optionals);

    expectTypeOf(arch.components).toEqualTypeOf<readonly ComponentDescriptor[]>();
    expectTypeOf(arch.optionals).toEqualTypeOf<readonly ComponentDescriptor[]>();
  });
});

describe("register", () => {
  it("returns a storage typed to the archetype", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position, Health]));
    expectTypeOf(storage.archetype.components).toEqualTypeOf<
      readonly [typeof Position, typeof Health]
    >();
  });
});
