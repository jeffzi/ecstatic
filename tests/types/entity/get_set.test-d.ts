import { describe, expectTypeOf, it } from "vitest";

import {
  archetype,
  component,
  createWorld,
  get,
  register,
  relation,
  set,
  spawn,
} from "../../../src/ecstatic/index.js";
import { Position } from "../_fixtures.js";

describe("get", () => {
  const world = createWorld();
  const movers = register(world, archetype([Position]));
  const id = spawn(movers);

  it("returns the field's value type", () => {
    expectTypeOf(get(movers, id, Position.x)).toEqualTypeOf<number>();
  });
});

describe("set", () => {
  const world = createWorld();
  const movers = register(world, archetype([Position]));
  const id = spawn(movers);

  it("accepts a partial update", () => {
    set(movers, id, Position.x, 5);
    set(movers, id, Position, {});
  });

  it("rejects unknown field names", () => {
    // @ts-expect-error "wrong" is not a field of Position
    set(movers, id, Position, { wrong: 5 });
  });

  it("rejects wrong value types", () => {
    // @ts-expect-error undefined is not assignable to number
    set(movers, id, Position.x, undefined);
    // @ts-expect-error string is not assignable to number
    set(movers, id, Position, { x: "oops" });
  });
});

describe("set on relation fields", () => {
  const Rel = relation("GetSetTd_Rel", [], { weight: 0 });
  const world = createWorld();
  const simple = register(world, archetype([Position]));
  const storage = register(world, archetype([Position, Rel]));
  const targetId = spawn(simple);
  const id = spawn(storage, { GetSetTd_Rel: { target: targetId } });

  it("rejects writing the reserved target field", () => {
    // @ts-expect-error cannot write relation target field — use link() instead
    set(storage, id, Rel.target, targetId);
  });

  it("rejects the reserved target field in the record form", () => {
    // @ts-expect-error cannot write relation target field — use link() instead
    set(storage, id, Rel, { target: targetId });
  });

  it("allows data fields in the record form", () => {
    set(storage, id, Rel, { weight: 5 });
  });
});

describe("set on a plain component that declares a target field", () => {
  const Anchor = component("GetSetTd_Anchor", { target: 0, slack: 1 });
  const world = createWorld();
  const storage = register(world, archetype([Anchor]));
  const id = spawn(storage);

  it("accepts the record form including the target field", () => {
    set(storage, id, Anchor, { target: 7, slack: 2 });
  });
});
