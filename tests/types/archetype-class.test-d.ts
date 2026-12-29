import { describe, expectTypeOf, it } from "vitest";

import type { ComponentDescriptor } from "../../src/ecstatic/component.js";
import {
  Archetype,
  type ComponentsOf,
  createWorld,
  type OptionalsOf,
  register,
  type Storage,
} from "../../src/ecstatic/index.js";
import { Health, Position, Shield, Stunned } from "./_fixtures.js";

class Ship extends Archetype([Position, Health], [Shield, Stunned]) {}

describe("Archetype class declaration", () => {
  it("rejects instantiation", () => {
    // @ts-expect-error archetype classes are declarations, never instances
    const _ship = new Ship();
  });
});

describe("register with an archetype class", () => {
  const world = createWorld();
  const ships = register(world, Ship);

  it("infers the named instance type", () => {
    expectTypeOf(ships).toEqualTypeOf<Storage<Ship>>();
  });

  it("rejects a class that is not an archetype declaration", () => {
    class Foo {
      readonly notAnArchetype = true;
    }

    // @ts-expect-error Foo does not declare an archetype
    register(world, Foo);
  });
});

describe("component-tuple type helpers on an archetype class", () => {
  it("extracts the required component tuple", () => {
    expectTypeOf<ComponentsOf<Ship>>().toEqualTypeOf<readonly [typeof Position, typeof Health]>();
  });

  it("extracts the optional component tuple", () => {
    expectTypeOf<OptionalsOf<Ship>>().toEqualTypeOf<readonly [typeof Shield, typeof Stunned]>();
  });
});

describe("component-list statics on an archetype class", () => {
  it("types the required component tuple", () => {
    expectTypeOf(Ship.components).toEqualTypeOf<readonly [typeof Position, typeof Health]>();
  });

  it("types the optional component tuple", () => {
    expectTypeOf(Ship.optionals).toEqualTypeOf<readonly [typeof Shield, typeof Stunned]>();
  });

  it("types read-only lists when built from mutable array variables", () => {
    const required: ComponentDescriptor[] = [Position];
    const optionals: ComponentDescriptor[] = [Shield];

    class Hull extends Archetype(required, optionals) {}

    expectTypeOf(Hull.components).toEqualTypeOf<readonly ComponentDescriptor[]>();
    expectTypeOf(Hull.optionals).toEqualTypeOf<readonly ComponentDescriptor[]>();
  });
});
