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
  relation,
  set,
  spawn,
} from "ecstatic";

const Spot = component("PerchSpot", { x: 0, y: 0, lit: false });
const Nest = component("PerchNest", { eggs: 0, warm: false });
const Song = component("PerchSong");
const Mate = relation("PerchMate");

/** Calls every op but despawn on the current entity of the storage the loop iterates. */
export function scenario(): unknown {
  const world = createWorld();
  const anchor = spawn(register(world, archetype([Song])));
  const storage = register(world, archetype([Spot, Mate], [Nest, Song]));
  const target = { target: anchor };
  const ids = [
    spawn(storage, { PerchSpot: { x: 1 }, PerchMate: target, PerchNest: { eggs: 3, warm: true } }),
    spawn(storage, { PerchSpot: { x: 2, lit: true }, PerchMate: target, PerchSong: true }),
    spawn(storage, { PerchSpot: { x: 3 }, PerchMate: target }),
  ];
  let trace = "";

  each(storage, (e) => {
    trace += `${has(storage, e.id, Nest)},${has(storage, e.id, [Nest, Song])},`;
    trace += `${hasAny(storage, e.id, [Nest, Song])},${get(storage, e.id, Mate.target) === anchor};`;
  });

  each(storage, (e) => {
    enable(storage, e.id, Song);
    enable(storage, e.id, Nest, { warm: true });
    set(storage, e.id, Spot.x, get(storage, e.id, Spot.x) * 10);
    set(storage, e.id, Spot.lit, !get(storage, e.id, Spot.lit));
    set(storage, e.id, Nest.eggs, get(storage, e.id, Nest.eggs) + 1);
    set(storage, e.id, Nest.warm, !get(storage, e.id, Nest.warm));
    set(storage, e.id, Spot, { y: e.PerchSpot.x, x: e.PerchSpot.y });
    disable(storage, e.id, Song);
  });

  let singing = 0;
  each(storage, { all: [Song] }, () => {
    singing += 1;
  });

  return {
    trace,
    singing,
    spots: ids.map((id) => [
      get(storage, id, Spot.x),
      get(storage, id, Spot.y),
      get(storage, id, Spot.lit),
    ]),
    nests: ids.map((id) => [get(storage, id, Nest.eggs), get(storage, id, Nest.warm)]),
  };
}
