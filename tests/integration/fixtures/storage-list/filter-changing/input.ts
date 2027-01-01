// rewrite-applies: storage-list
// rewrite-applies: mode-hoisted
// rewrite-applies: mode-realloc-safe
// rewrite-applies: filter-masked
// rewrite-applies: filter-runtime
// rewrite-applies: return-labeled
// rewrite-applies: throw
import {
  archetype,
  component,
  createWorld,
  despawn,
  each,
  type EachFilter,
  type EntityId,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("HiveSpot", { x: 0 });
const Wax = component("HiveWax");
const Comb = component("HiveComb", { cells: 0 });
const Near = archetype([Spot], [Wax]);
const Far = archetype([Spot, Comb], [Wax]);

/** The values of a row at `x`, which holds wax when `x` is odd. */
function waxed(x: number): { HiveSpot: { x: number }; HiveWax?: true } {
  return { HiveSpot: { x }, ...(x % 2 === 1 ? { HiveWax: true } : {}) };
}

/** Two storages of one world, `near` with rows whose x is 1 to 4 and `far` with 11 to 14; the odd ones hold wax. */
interface Hives {
  readonly near: Storage<typeof Near>;
  readonly far: Storage<typeof Far>;
  readonly victim: EntityId | undefined;
}

function hives(): Hives {
  const world = createWorld();
  const near = register(world, Near);
  const far = register(world, Far);
  for (const x of [1, 2, 3, 4]) spawn(near, waxed(x));
  const farIds = [11, 12, 13, 14].map((x) => spawn(far, waxed(x)));
  return { near, far, victim: farIds[0] };
}

/** The x of every row of both storages, in visit order. */
function left({ near, far }: Hives): string {
  let xs = "";
  each([near, far], (e) => {
    xs += `${e.HiveSpot.x};`;
  });
  return xs;
}

/** Spawns past the capacity of the later storage from the earlier one's rows, then of the current one. */
function spawning(): unknown {
  const literal = hives();
  const held = hives();
  const filter: EachFilter = { all: [Wax] };
  let visited = "";
  const fill = (storage: typeof literal.far, x: number): void => {
    for (let k = 0; k < 40; k++) {
      spawn(storage, { HiveSpot: { x: x + k }, ...(k < 2 ? { HiveWax: true } : {}) });
    }
  };

  each([literal.near, literal.far], [Wax], (e) => {
    visited += `${e.HiveSpot.x};`;
    if (e.HiveSpot.x === 3 || e.HiveSpot.x === 13) fill(literal.far, 100 * e.HiveSpot.x);
    e.HiveSpot.x += 10_000;
  });
  visited += "|";
  each([held.near, held.far], filter, (e) => {
    visited += `${e.HiveSpot.x};`;
    if (e.HiveSpot.x === 3 || e.HiveSpot.x === 13) fill(held.far, 100 * e.HiveSpot.x);
    e.HiveSpot.x += 10_000;
  });

  return [visited, left(literal), left(held)];
}

/** Despawns a row of the later storage from the earlier one's rows, then the current entity. */
function despawning(): unknown {
  const literal = hives();
  const held = hives();
  const filter: EachFilter = { none: [Wax] };
  let visited = "";

  each([literal.near, literal.far], [Wax], (e) => {
    visited += `${e.HiveSpot.x};`;
    if (e.HiveSpot.x === 3 && literal.victim !== undefined) despawn(literal.far, literal.victim);
    if (e.HiveSpot.x === 13) despawn(literal.far, e.id);
  });
  visited += "|";
  each([held.near, held.far], filter, (e) => {
    visited += `${e.HiveSpot.x};`;
    if (e.HiveSpot.x === 2 && held.victim !== undefined) despawn(held.far, held.victim);
    if (e.HiveSpot.x === 4) despawn(held.near, e.id);
  });

  return [visited, left(literal), left(held)];
}

/** Leaves rows with a `return` from inside a loop, and the call with a `throw` in the second of three passes. */
function leaving(): unknown {
  const { near, far } = hives();
  const filter: EachFilter = { all: [Wax] };
  const seen: string[] = [];

  const literalPass = (): void => {
    // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
    each([near, far, near], [Wax], (e) => {
      for (let turn = 0; turn < 3; turn++) {
        if (turn === 1 && e.HiveSpot.x === 3) return;
        seen.push(`${e.HiveSpot.x}:${turn}`);
      }
      if (e.HiveSpot.x === 13) throw new RangeError("full");
    });
  };
  const boundPass = (): void => {
    // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
    each([near, far, near], filter, (e) => {
      for (let turn = 0; turn < 3; turn++) {
        if (turn === 1 && e.HiveSpot.x === 3) return;
        seen.push(`${e.HiveSpot.x}:${turn}`);
      }
      if (e.HiveSpot.x === 13) throw new RangeError("full");
    });
  };
  for (const run of [literalPass, boundPass]) {
    try {
      run();
    } catch (error) {
      seen.push(error instanceof RangeError ? error.message : "other");
    }
  }

  return seen;
}

/**
 * Changes filtered lists of storages from the callback, and leaves their rows early, each under a literal filter and
 * under one held in a binding.
 *
 * @returns What every call visited, in visit order, and the x of the rows it left.
 */
export function scenario(): unknown {
  return [spawning(), despawning(), leaving()];
}
