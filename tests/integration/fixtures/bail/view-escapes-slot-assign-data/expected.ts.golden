import { createWorld, each, register, spawn } from "ecstatic";

import { Mover } from "../../schema.js";

/** Assigns a required data slot, which is read-only and throws in strict code. */
export function scenario(): unknown {
  const world = createWorld();
  const movers = register(world, Mover);
  spawn(movers, { Position: { x: 1, y: 0 } });
  let thrown = "none";

  try {
    // expect-diagnostic: 99918 VIEW_ESCAPES 5 `line 16, column 7: an assignment to a slot`
    each(movers, (e) => {
      // @ts-expect-error -- assigning the read-only slot is the behavior under test
      e.Position = { x: e.Position.x * 10, y: 0 };
    });
  } catch (error) {
    thrown = error instanceof Error ? error.constructor.name : typeof error;
  }

  return { thrown };
}
