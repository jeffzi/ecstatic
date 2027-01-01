// rewrite-applies: storage-list
// rewrite-applies: mode-hoisted
// rewrite-applies: row-has
// rewrite-applies: row-has-array
// rewrite-applies: row-has-any
// rewrite-applies: row-enable
// rewrite-applies: row-enable-values
// rewrite-applies: row-disable
// rewrite-applies: row-get-required
// rewrite-applies: row-get-optional
// rewrite-applies: row-set-required
// rewrite-applies: row-set-optional
// rewrite-applies: row-set-record
// rewrite-applies: row-world-form
import {
  archetype,
  component,
  createWorld,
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

const Spot = component("MirrorSpot", { x: 0, y: 0 });
const Halo = component("MirrorHalo", { glow: 0 });
const Song = component("MirrorSong");
const Mark = component("MirrorMark");
const Here = archetype([Spot], [Halo, Song, Mark]);
const There = archetype([Spot, Halo], [Mark, Song]);

/**
 * Two worlds with one storage each. The entities of both have the same ids, so a call on the current entity reaches
 * one in either world. `Halo` is optional in the near storage and required in the far one, and the bits of the tags
 * both hold differ.
 */
interface Mirrors {
  readonly near: World;
  readonly far: World;
  readonly here: Storage<typeof Here>;
  readonly there: Storage<typeof There>;
  /** Reads every row of both storages. */
  readonly rows: () => unknown;
}

function mirrors(): Mirrors {
  const near = createWorld();
  const far = createWorld();
  const here = register(near, Here);
  const there = register(far, There);
  const ids = [1, 2].map((x) => {
    spawn(there, { MirrorSpot: { x: x * 100 }, MirrorHalo: { glow: x * 10 }, MirrorMark: true });
    return spawn(here, { MirrorSpot: { x }, ...(x === 1 ? { MirrorSong: true } : {}) });
  });
  const rows = (): unknown =>
    ids.map((id) => [
      get(here, id, Spot.x),
      get(here, id, Spot.y),
      has(here, id, Halo) ? get(here, id, Halo.glow) : "no halo",
      has(here, id, Song),
      has(here, id, Mark),
      get(there, id, Spot.x),
      get(there, id, Spot.y),
      get(there, id, Halo.glow),
      has(there, id, Song),
      has(there, id, Mark),
    ]);
  return { near, far, here, there, rows };
}

/** Calls every op but despawn through each world, in the pass over its storage and in the other. */
function throughWorlds(): unknown {
  const { near, far, here, there, rows } = mirrors();
  let trace = "";

  each([here, there], (e) => {
    trace += `${has(near, e.id, Song)},${has(far, e.id, Song)},${has(near, e.id, [Song, Mark])},`;
    trace += `${has(far, e.id, [Mark, Song])},${hasAny(near, e.id, [Song, Mark])},`;
    trace += `${hasAny(far, e.id, [Song, Mark])},${get(near, e.id, Spot.x)},`;
    trace += `${get(far, e.id, Spot.x)},${get(far, e.id, Halo.glow)};`;
    enable(near, e.id, Halo, { glow: e.MirrorSpot.x });
    trace += `${get(near, e.id, Halo.glow)};`;
    enable(near, e.id, Mark);
    enable(far, e.id, Song);
    disable(near, e.id, Song);
    disable(far, e.id, Mark);
    set(near, e.id, Spot.x, get(near, e.id, Spot.x) + 1);
    set(far, e.id, Spot, { x: get(far, e.id, Spot.x) + 2, y: e.MirrorSpot.x });
    set(near, e.id, Halo.glow, get(near, e.id, Halo.glow) + 3);
    set(far, e.id, Halo, { glow: get(far, e.id, Halo.glow) + 4 });
  });

  return [trace, rows()];
}

/** Calls every op but despawn through each listed storage, in its own pass and in the other. */
function throughStorages(): unknown {
  const { here, there, rows } = mirrors();
  let trace = "";

  each([here, there], (e) => {
    trace += `${has(here, e.id, Song)},${has(there, e.id, Song)},${has(here, e.id, [Song, Mark])},`;
    trace += `${hasAny(there, e.id, [Song, Mark])},${get(here, e.id, Spot.x)},`;
    trace += `${get(there, e.id, Halo.glow)};`;
    enable(here, e.id, Halo, { glow: e.MirrorSpot.x });
    enable(there, e.id, Song);
    disable(here, e.id, Song);
    disable(there, e.id, Mark);
    set(here, e.id, Spot.x, e.MirrorSpot.x + 1);
    set(there, e.id, Spot, { x: e.MirrorSpot.x + 2, y: 3 });
    set(here, e.id, Halo.glow, get(here, e.id, Halo.glow) + 4);
    set(there, e.id, Halo.glow, get(there, e.id, Halo.glow) + 5);
  });

  return [trace, rows()];
}

/** Tests a component that only one of the storages holds as optional: the runtime rejects the test of the other. */
function rejected(): unknown {
  const { near, far, here, there } = mirrors();
  let trace = "";
  // Nested as they are caught: reading an error's message, or pushing it to an array, would keep the calls from being
  // rewritten.
  let thrown: unknown[] = [];

  each([here, there], (e) => {
    trace += `${has(near, e.id, Halo)},`;
    try {
      trace += `${has(far, e.id, Halo)};`;
    } catch (error) {
      trace += "rejected;";
      thrown = [thrown, error];
    }
  });

  return [trace, thrown.flat(Infinity)];
}

/** Names a storage the list holds twice, so both passes iterate it. */
function listedTwice(): unknown {
  const { here, rows } = mirrors();
  let trace = "";

  each([here, here], (e) => {
    trace += `${has(here, e.id, Song)};`;
    if (has(here, e.id, Song)) disable(here, e.id, Song);
    else enable(here, e.id, Song);
    set(here, e.id, Spot.y, e.MirrorSpot.y + 1);
  });

  return [trace, rows()];
}

/**
 * Calls ops on the current entity in lists of storages, through a world and through a storage, each of which is the
 * iterated one in some passes only.
 *
 * @returns What the calls read, and the rows they left in both worlds.
 */
export function scenario(): unknown {
  return [throughWorlds(), throughStorages(), rejected(), listedTwice()];
}
