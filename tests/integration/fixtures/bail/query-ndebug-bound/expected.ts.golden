import { createWorld, get, query, register, spawn } from "ecstatic";

import { Mover, Position } from "../../schema.js";

/** Moves every row a query matches where a block's own `NDEBUG` is in scope at the call. */
export function scenario(): unknown {
  const world = createWorld();
  const movers = register(world, Mover);
  const ids = [
    spawn(movers, { Position: { x: 1, y: 0 } }),
    spawn(movers, { Position: { x: 2, y: 0 } }),
  ];
  const forms: string[] = [];

  {
    const NDEBUG = "const";
    // expect-diagnostic: warning 99921 NDEBUG_BOUND 5
    query(world, [Position], (e) => {
      e.Position.x += 1;
    });
    forms.push(NDEBUG);
  }

  return { forms, xs: ids.map((id) => get(movers, id, Position.x)) };
}
