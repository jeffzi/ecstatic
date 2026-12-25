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
} from "ecstatic";

const Spot = component("StaySpot", { x: 0 });
const Mark = component("StayMark");
const Stay = archetype([Spot], [Mark]);

/** A storage of three rows whose x is 0, 1, then 2, the first one marked. */
function filled(): Storage<typeof Stay> {
  const storage = register(createWorld(), Stay);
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
  const storage = filled();
  const trace: unknown[] = [];
  each(storage, (e) => {
    trace.push(has(storage, e.id, Mark), hasAny(storage, e.id, [Mark]));
    enable(storage, e.id, Mark);
    disable(storage, e.id, Mark);
    set(storage, e.id, Spot.x, get(storage, e.id, Spot.x) + 10);
  });
  return [trace, left(storage)];
}

/** Despawns twice on each row, so the second call and the read after it may find another entity in the row. */
function besideRemoval(): unknown {
  const storage = filled();
  let marked = 0;
  each(storage, (e) => {
    if (has(storage, e.id, Mark)) marked += 1;
    if (e.StaySpot.x === 1) despawn(storage, e.id);
    else if (e.StaySpot.x === 2) despawn(storage, e.id);
  });
  return [marked, left(storage)];
}

/** Despawns in a loop of the body, which can run the call again once the row holds another entity. */
function repeated(): unknown {
  const storage = filled();
  each(storage, (e) => {
    for (let turn = 0; turn < 2; turn++) {
      if (e.StaySpot.x === turn) despawn(storage, e.id);
    }
  });
  return left(storage);
}

/** Despawns after a call to a function that could have moved the current entity. */
function late(): unknown {
  const storage = filled();
  const visited: number[] = [];
  each(storage, (e) => {
    visited.push(e.StaySpot.x);
    despawn(storage, e.id);
  });
  return [visited, left(storage)];
}

/**
 * Runs every loop whose in-loop calls the rewrite leaves as written because the current entity can have left its row.
 *
 * @returns What each loop read and left.
 */
export function scenario(): unknown {
  return [besideHazard(), besideRemoval(), repeated(), late()];
}
