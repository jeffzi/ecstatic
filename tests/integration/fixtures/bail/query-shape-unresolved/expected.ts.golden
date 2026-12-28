import { createWorld, query, type QueryFilter, register, spawn } from "ecstatic";

import { Mover, Position } from "../../schema.js";

/** Queries a target whose type does not name its components. */
export function scenario(): unknown {
  const world = createWorld();
  const movers = register(world, Mover);
  spawn(movers, { Position: { x: 1, y: 0 } });
  spawn(movers, { Position: { x: 2, y: 0 } });
  const untyped: QueryFilter = { all: [Position] };
  const visited: number[] = [];

  // expect-diagnostic: 99910 SHAPE_UNRESOLVED 3
  query(world, untyped, (e) => {
    visited.push(e.id);
  });

  return { visited };
}
