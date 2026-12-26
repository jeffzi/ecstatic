// rewrite-applies: filter-runtime
// rewrite-applies: row-has
// rewrite-applies: row-get-required
// rewrite-applies: row-get-optional
// rewrite-applies: row-set-required
// rewrite-applies: row-set-record
// rewrite-applies: row-world-form
import {
  archetype,
  component,
  createWorld,
  each,
  type EachFilter,
  get,
  has,
  register,
  set,
  spawn,
} from "ecstatic";

const Spot = component("KnotSpot", { x: 0, y: 0 });
const Loop = component("KnotLoop", { turns: 0 });
const Knot = archetype([Spot], [Loop]);

/**
 * Nests calls in the values of others, in a body that runs in the unfiltered and the filtered loop of a filter known
 * only at run time.
 *
 * @returns Each row's x and y after both passes.
 */
export function scenario(): unknown {
  const world = createWorld();
  const storage = register(world, Knot);
  const ids = [
    spawn(storage, { KnotSpot: { x: 1, y: 2 }, KnotLoop: { turns: 5 } }),
    spawn(storage, { KnotSpot: { x: 3, y: 4 } }),
  ];
  const every: EachFilter = { all: [Spot] };
  const looped: EachFilter = { all: [Loop] };

  for (const filter of [every, looped]) {
    each(storage, filter, (e) => {
      set(storage, e.id, Spot, {
        x: get(world, e.id, Spot.y),
        y: get(world, e.id, Spot.x) + get(world, e.id, Spot.y),
      });
      set(
        storage,
        e.id,
        Spot.x,
        get(world, e.id, Spot.x) + (has(storage, e.id, Loop) ? get(world, e.id, Loop.turns) : 100),
      );
    });
  }

  return ids.map((id) => [get(storage, id, Spot.x), get(storage, id, Spot.y)]);
}
