// rewrite-applies: storage-list
// rewrite-applies: mode-hoisted
// rewrite-applies: filter-masked
// rewrite-applies: filter-skip
// rewrite-applies: filter-trivial
// rewrite-applies: filter-element-guard
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  enable,
  type EntityId,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("KilnSpot", { x: 0 });
const Glaze = component("KilnGlaze", { coats: 0 });
const Crack = component("KilnCrack");
const Raw = archetype([Spot]);
const Dipped = archetype([Spot], [Glaze, Crack]);
const Fired = archetype([Spot, Glaze]);

/** Storages that lack a glaze, hold it as optional in one row of three, and require it, with the ids of two dipped rows. */
interface Kiln {
  readonly raw: Storage<typeof Raw>;
  readonly dipped: Storage<typeof Dipped>;
  readonly fired: Storage<typeof Fired>;
  readonly glazed: EntityId;
  readonly plain: EntityId;
}

function kiln(): Kiln {
  const world = createWorld();
  const raw = register(world, Raw);
  const dipped = register(world, Dipped);
  const fired = register(world, Fired);
  spawn(raw, { KilnSpot: { x: 1 } });
  const glazed = spawn(dipped, { KilnSpot: { x: 2 }, KilnGlaze: { coats: 2 } });
  const plain = spawn(dipped, { KilnSpot: { x: 3 } });
  spawn(dipped, { KilnSpot: { x: 4 }, KilnCrack: true });
  spawn(fired, { KilnSpot: { x: 5 }, KilnGlaze: { coats: 5 } });
  spawn(fired, { KilnSpot: { x: 6 } });
  return { raw, dipped, fired, glazed, plain };
}

/** The masks of every matcher `storage` holds, in the order they were registered. */
function masks(storage: Pick<Storage, "matchers">): number[][] {
  return storage.matchers.map((m) => [m.allMask, m.anyMask, m.noneMask]);
}

/**
 * Filters by each axis alone, where each call leaves one storage without a row, one that needs a row test, and one
 * whole; then by two axes beside a storage that has no rows.
 */
function folded(): unknown {
  const { raw, dipped, fired } = kiln();
  const idle = register(createWorld(), Dipped);
  let all = "";
  let any = "";
  let none = "";
  let gap = "";

  each([raw, dipped, fired], [Glaze], (e) => {
    all += `${e.KilnSpot.x};`;
  });
  each([fired, dipped, raw], { any: [Glaze, Crack] }, (e) => {
    any += `${e.KilnSpot.x};`;
  });
  each([raw, dipped, fired], { none: [Glaze] }, (e) => {
    none += `${e.KilnSpot.x};`;
  });
  each([idle, dipped], { all: [Glaze], none: [Crack] }, (e) => {
    gap += `${e.KilnSpot.x};`;
  });

  return [all, any, none, gap, [raw, dipped, fired, idle].map(masks)];
}

/** Changes, from the first storage's row, which rows of the second one match. */
function changedByEarlierPass(): unknown {
  const { dipped, fired, glazed, plain } = kiln();
  const trace: unknown[] = [];

  each([fired, dipped], [Glaze], (e) => {
    trace.push(e.KilnSpot.x, masks(dipped));
    if (e.KilnSpot.x === 5) {
      disable(dipped, glazed, Glaze);
      enable(dipped, plain, Glaze);
    }
  });

  return trace;
}

/** Lists one storage twice, whose first pass leaves the second one no row. */
function listedTwice(): unknown {
  const { dipped } = kiln();
  let visited = "";

  each([dipped, dipped], { any: [Glaze, Crack] }, (e) => {
    visited += `${e.KilnSpot.x};`;
    disable(dipped, e.id, Glaze);
    disable(dipped, e.id, Crack);
  });

  return [visited, masks(dipped)];
}

/** Runs one call site over the same two storages in both orders. */
function alternating(): unknown {
  const first = kiln().dipped;
  const second = kiln().dipped;
  each(second, (e) => {
    e.KilnSpot.x += 10;
  });
  const sweep = (a: typeof first, b: typeof first): string => {
    let visited = "";
    each([a, b], [Glaze], (e) => {
      visited += `${e.KilnSpot.x},${e.KilnGlaze.coats};`;
      e.KilnGlaze.coats += 1;
    });
    return visited;
  };

  return [
    sweep(first, second),
    sweep(first, second),
    sweep(second, first),
    masks(first),
    masks(second),
  ];
}

/**
 * Filters lists of storages by literals that no row, some rows, or every row of a listed storage satisfies.
 *
 * @returns The rows each call visited, in visit order, and the matchers the storages hold.
 */
export function scenario(): unknown {
  return [folded(), changedByEarlierPass(), listedTwice(), alternating()];
}
