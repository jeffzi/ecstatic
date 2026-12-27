// rewrite-applies: mode-hoisted
// rewrite-applies: mode-realloc-safe
import {
  archetype,
  component,
  createWorld,
  despawn,
  disable,
  each,
  enable,
  get,
  has,
  hasAny,
  register,
  set,
  spawn,
  type Storage,
  type World,
} from "ecstatic";

const Spot = component("StaySpot", { x: 0 });
const Mark = component("StayMark");
const Stay = archetype([Spot], [Mark]);

/** A storage of `world` with three rows whose x is 0, 1, then 2, the first one marked. */
function filled(world: World): Storage<typeof Stay> {
  const storage = register(world, Stay);
  spawn(storage, { StaySpot: { x: 0 }, StayMark: true });
  spawn(storage, { StaySpot: { x: 1 } });
  spawn(storage, { StaySpot: { x: 2 } });
  return storage;
}

/** The x of every row of `storage`, in visit order. */
function left(storage: Storage<typeof Stay>): number[] {
  const xs: number[] = [];
  each(storage, (e) => {
    xs.push(e.StaySpot.x);
  });
  return xs;
}

/** Calls every op but despawn beside a call to a function that could move the current entity. */
function besideHazard(): unknown {
  const world = createWorld();
  const storage = filled(world);
  const trace: unknown[] = [];
  each(storage, (e) => {
    trace.push(has(storage, e.id, Mark), hasAny(storage, e.id, [Mark]));
    enable(storage, e.id, Mark);
    disable(storage, e.id, Mark);
    set(storage, e.id, Spot.x, get(world, e.id, Spot.x) + 10);
  });
  return [trace, left(storage)];
}

/** Despawns beside a test of the current entity, which may no longer be in its row. */
function besideRemoval(): unknown {
  const storage = filled(createWorld());
  let marked = 0;
  each(storage, (e) => {
    if (has(storage, e.id, Mark)) marked += 1;
    if (e.StaySpot.x === 1) despawn(storage, e.id);
    else if (e.StaySpot.x === 2) despawn(storage, e.id);
  });
  return [marked, left(storage)];
}

/**
 * Runs loops whose calls on the current entity stay as written because it can have left its row. A `despawn` stays
 * as written in any loop.
 *
 * @returns What each loop read and left.
 */
export function scenario(): unknown {
  return [besideHazard(), besideRemoval()];
}
