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
  relation,
  set,
  spawn,
} from "ecstatic";

const Spot = component("RoostSpot", { x: 0, y: 0, lit: false });
const Nest = component("RoostNest", { eggs: 0, warm: false });
const Song = component("RoostSong");
const Mate = relation("RoostMate");

/** Calls every op but despawn on the current entity through the world of the storage the loop iterates. */
export function scenario(): unknown {
  const world = createWorld();
  const anchor = spawn(register(world, archetype([Song])));
  const storage = register(world, archetype([Spot, Mate], [Nest, Song]));
  const target = { target: anchor };
  const ids = [
    spawn(storage, { RoostSpot: { x: 1 }, RoostMate: target, RoostNest: { eggs: 3, warm: true } }),
    spawn(storage, { RoostSpot: { x: 2, lit: true }, RoostMate: target, RoostSong: true }),
    spawn(storage, { RoostSpot: { x: 3 }, RoostMate: target }),
  ];
  let trace = "";

  each(storage, (e) => {
    trace += `${has(world, e.id, Nest)},${has(world, e.id, [Nest, Song])},`;
    trace += `${hasAny(world, e.id, [Nest, Song])},${get(world, e.id, Mate.target) === anchor};`;
  });

  each(storage, (e) => {
    enable(world, e.id, Song);
    trace += `${has(world, e.id, Song)};`;
    enable(world, e.id, Nest, { warm: true });
    set(world, e.id, Spot.x, get(world, e.id, Spot.x) * 10);
    set(world, e.id, Spot.lit, !get(world, e.id, Spot.lit));
    set(world, e.id, Nest.eggs, get(world, e.id, Nest.eggs) + 1);
    set(world, e.id, Nest.warm, !get(world, e.id, Nest.warm));
    set(world, e.id, Spot, { y: e.RoostSpot.x, x: e.RoostSpot.y });
    disable(world, e.id, Song);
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
