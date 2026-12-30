// rewrite-applies: storage-list
// rewrite-applies: mode-hoisted
// rewrite-applies: mode-realloc-safe
import {
  archetype,
  component,
  createWorld,
  despawn,
  each,
  type EntityId,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("PondSpot", { x: 0 });
const Reed = component("PondReed", { y: 0 });
const Shore = archetype([Spot]);
const Marsh = archetype([Spot, Reed]);

/** Two storages of one world, `shore` with rows whose x is 1, 2, then 3, and `marsh` with 11, 12, then 13. */
interface Banks {
  readonly shore: Storage<typeof Shore>;
  readonly marsh: Storage<typeof Marsh>;
  readonly marshIds: readonly EntityId[];
}

function banks(): Banks {
  const world = createWorld();
  const shore = register(world, Shore);
  const marsh = register(world, Marsh);
  for (const x of [1, 2, 3]) spawn(shore, { PondSpot: { x } });
  const marshIds = [11, 12, 13].map((x) => spawn(marsh, { PondSpot: { x } }));
  return { shore, marsh, marshIds };
}

/** The x of every row of both storages, in visit order. */
function left({ shore, marsh }: Banks): number[] {
  const xs: number[] = [];
  each(shore, (e) => {
    xs.push(e.PondSpot.x);
  });
  each(marsh, (e) => {
    xs.push(e.PondSpot.x);
  });
  return xs;
}

/** Spawns into the later storage past its capacity from the earlier one's rows, then again from its own. */
function spawning(): unknown {
  const held = banks();
  const { shore, marsh } = held;
  const visited: number[] = [];
  each([shore, marsh], (e) => {
    visited.push(e.PondSpot.x);
    if (e.PondSpot.x === 2 || e.PondSpot.x === 12) {
      for (let k = 0; k < 40; k++) spawn(marsh, { PondSpot: { x: 100 + k } });
    }
    e.PondSpot.x += 1000;
  });
  return [visited, left(held)];
}

/** Despawns a row of the later storage from the earlier one's rows. */
function despawningLater(): unknown {
  const held = banks();
  const { shore, marsh, marshIds } = held;
  const [victim] = marshIds;
  let visited = "";
  each([shore, marsh], (e) => {
    visited += `${e.PondSpot.x};`;
    if (e.PondSpot.x === 2 && victim !== undefined) despawn(marsh, victim);
    e.PondSpot.x += 1000;
  });
  return [visited, left(held)];
}

/** Despawns the current entity in every storage. */
function despawningCurrent(): unknown {
  const held = banks();
  const { shore, marsh } = held;
  let visited = "";
  each([shore, marsh], (e) => {
    visited += `${e.PondSpot.x};`;
    if (e.PondSpot.x === 2) despawn(shore, e.id);
    if (e.PondSpot.x === 13) despawn(marsh, e.id);
  });
  return [visited, left(held)];
}

/**
 * Changes the listed storages from the callback.
 *
 * @returns The x of each row every call visited, then those of the rows it left.
 */
export function scenario(): unknown {
  return [spawning(), despawningLater(), despawningCurrent()];
}
