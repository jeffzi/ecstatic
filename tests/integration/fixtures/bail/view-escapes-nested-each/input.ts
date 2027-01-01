import { createWorld, each, register, spawn } from "ecstatic";

import { Mover, Statue } from "../../schema.js";

/** Pairs every mover with every statue from an inner each that keeps its runtime call: its callback has two parameters. */
export function scenario(): unknown {
  const world = createWorld();
  const movers = register(world, Mover);
  const statues = register(world, Statue);
  spawn(movers, { Position: { x: 1, y: 0 } });
  spawn(movers, { Position: { x: 2, y: 0 } });
  spawn(statues, { Health: { hp: 4 } });
  const pairs: number[][] = [];

  // expect-diagnostic: 99918 VIEW_ESCAPES 3 `line 19, column 19: a reference from a nested callback that keeps its runtime call`
  each(movers, (outer) => {
    // expect-diagnostic: 99914 CALLBACK_PARAMS 5
    each(statues, (inner, step = 1) => {
      pairs.push([outer.id, inner.id + step]);
    });
  });

  return { pairs };
}
