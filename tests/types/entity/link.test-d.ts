import { describe, expectTypeOf, it } from "vitest";

import type { With } from "../../../src/ecstatic/index.js";
import {
  archetype,
  createWorld,
  getTarget,
  link,
  register,
  relation,
  spawn,
} from "../../../src/ecstatic/index.js";
import { Health, Position } from "../_fixtures.js";

const Owner = relation("LinkTd_Owner", [Position]);
const DataRel = relation("LinkTd_Data", [], { weight: 0 });

const world = createWorld();
const movers = register(world, archetype([Position], [Owner, DataRel]));
const healthy = register(world, archetype([Health]));
const source = spawn(movers);
const positionTarget = spawn(movers);
const healthTarget = spawn(healthy);

describe("link", () => {
  it("constrains the target to entities carrying the constraint components", () => {
    link(world, source, Owner, positionTarget);
    // @ts-expect-error the target's archetype lacks Position
    link(world, source, Owner, healthTarget);
  });

  it("types values as the relation's data fields only", () => {
    link(world, source, DataRel, positionTarget, { weight: 2 });
    // @ts-expect-error target is not a data field — it is the link column
    link(world, source, DataRel, positionTarget, { target: positionTarget });
    // @ts-expect-error string is not assignable to number
    link(world, source, DataRel, positionTarget, { weight: "oops" });
  });
});

describe("getTarget", () => {
  it("returns the constraint-shaped id or undefined", () => {
    const target = getTarget(world, source, Owner);

    expectTypeOf(target).toEqualTypeOf<With<[typeof Position]> | undefined>();
  });
});

describe("multi-component constraint on link", () => {
  const Multi = relation("LinkTd_Multi", [Position, Health]);
  const multiStorage = register(world, archetype([Position, Health], [Multi]));
  const multiSource = spawn(multiStorage);
  const goodTarget = spawn(multiStorage);

  it("demands a target satisfying With<[A, B]>", () => {
    link(world, multiSource, Multi, goodTarget);
    // @ts-expect-error the target's archetype lacks Health
    link(world, multiSource, Multi, positionTarget);
  });
});
