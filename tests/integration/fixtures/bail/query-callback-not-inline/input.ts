import { createWorld, query, register, spawn } from "ecstatic";

import { Mover, Position } from "../../schema.js";

/** Visits the rows a query matches with a callback declared before the call. */
export function scenario(): unknown {
  const world = createWorld();
  const movers = register(world, Mover);
  spawn(movers, { Position: { x: 1, y: 0 } });
  spawn(movers, { Position: { x: 2, y: 0 } });
  const visited: number[] = [];
  const visit = (e: { readonly id: number }): void => {
    visited.push(e.id);
  };

  // expect-diagnostic: 99913 CALLBACK_NOT_INLINE 3
  query(world, [Position], visit);

  return { visited };
}
