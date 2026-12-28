import { describe, expectTypeOf, it } from "vitest";

import {
  archetype,
  createWorld,
  type EntityId,
  register,
  relation,
  spawn,
  spawnMany,
  type With,
} from "../../../src/ecstatic/index.js";
import { Position, Velocity } from "../_fixtures.js";

describe("spawnMany", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position, Velocity]));

  it("types overrides by the archetype's components", () => {
    spawnMany(storage, 3, { Position: { x: 10 } });
    // @ts-expect-error "wrong" is not a field of Position
    spawnMany(storage, 3, { Position: { wrong: 1 } });
  });

  it("accepts a target for an optional relation", () => {
    const Rel = relation("ManyTd_OptRel");
    const relStorage = register(world, archetype([Position], [Rel]));
    const targetId = spawn(storage);

    spawnMany(relStorage, 3, { ManyTd_OptRel: { target: targetId } });
  });

  it("brands the ids the 3-arg out form returns", () => {
    const out: EntityId[] = [];

    expectTypeOf(spawnMany(storage, 3, out)).toExtend<With<typeof Position>[]>();
  });

  it("accepts undefined overrides ahead of the out array", () => {
    const out: EntityId[] = [];

    spawnMany(storage, 2, undefined, out);
  });
});
