// rewrite-applies: storage-list
// rewrite-applies: filter-masked
// rewrite-applies: filter-runtime
// rewrite-applies: row-has
// rewrite-applies: row-has-any
// rewrite-applies: row-enable
// rewrite-applies: row-enable-values
// rewrite-applies: row-disable
// rewrite-applies: row-get-required
// rewrite-applies: row-get-optional
// rewrite-applies: row-set-required
// rewrite-applies: row-set-optional
// rewrite-applies: row-world-form
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  type EachFilter,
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

const Spot = component("ChoirSpot", { x: 0, y: 0 });
const Robe = component("ChoirRobe", { size: 0 });
const Solo = component("ChoirSolo");
const Rest = component("ChoirRest");
const Front = archetype([Spot], [Robe, Solo, Rest]);
const Back = archetype([Spot, Robe], [Rest, Solo]);

/** One world whose storages hold a robe as optional and as required, and the tags at different bits. */
interface Choirs {
  readonly world: World;
  readonly front: Storage<typeof Front>;
  readonly back: Storage<typeof Back>;
  /** Reads every row of both storages. */
  readonly rows: () => string;
}

function choirs(): Choirs {
  const world = createWorld();
  const front = register(world, Front);
  const back = register(world, Back);
  spawn(front, { ChoirSpot: { x: 1 }, ChoirRobe: { size: 1 }, ChoirSolo: true });
  spawn(front, { ChoirSpot: { x: 2 } });
  spawn(front, { ChoirSpot: { x: 3 }, ChoirSolo: true, ChoirRest: true });
  spawn(back, { ChoirSpot: { x: 10 }, ChoirRobe: { size: 10 }, ChoirSolo: true });
  spawn(back, { ChoirSpot: { x: 20 }, ChoirRobe: { size: 20 } });
  spawn(back, { ChoirSpot: { x: 30 }, ChoirRobe: { size: 30 }, ChoirSolo: true, ChoirRest: true });
  const rows = (): string => {
    let trace = "";
    each([front, back], (e) => {
      const { id } = e;
      trace += `${e.ChoirSpot.x},${e.ChoirSpot.y},${e.ChoirRobe?.size}`;
      trace += `,${hasAny(world, id, [Solo])},${hasAny(world, id, [Rest])};`;
    });
    return trace;
  };
  return { world, front, back, rows };
}

/** Calls ops on the current entity in the rows a literal filter leaves; an op's change is what the next one reads. */
function literal(): unknown {
  const { world, front, back, rows } = choirs();
  let trace = "";

  each([front, back], { all: [Solo] }, (e) => {
    trace += `${has(world, e.id, Rest)},${hasAny(world, e.id, [Solo, Rest])}`;
    trace += `,${get(world, e.id, Spot.x)}`;
    if (e.ChoirRobe !== undefined) set(world, e.id, Robe.size, get(world, e.id, Robe.size) + 1);
    enable(world, e.id, Rest);
    disable(world, e.id, Solo);
    set(world, e.id, Spot.y, e.ChoirSpot.x + 1);
    trace += `,${has(world, e.id, Rest)},${has(world, e.id, Solo)};`;
  });

  return [trace, rows()];
}

/** Calls ops on the current entity in the rows a filter held in a binding leaves. */
function bound(): unknown {
  const { world, front, back, rows } = choirs();
  const filter: EachFilter = { none: [Rest] };
  let trace = "";

  each([front, back], filter, (e) => {
    trace += `${has(world, e.id, Solo)},${hasAny(world, e.id, [Solo, Rest])}`;
    if (e.ChoirSpot.x < 10) enable(front, e.id, Robe, { size: e.ChoirSpot.x + 5 });
    trace += `,${get(world, e.id, Robe.size)}`;
    enable(world, e.id, Rest);
    disable(world, e.id, Solo);
    set(world, e.id, Spot.y, e.ChoirSpot.x + 2);
    trace += `,${has(world, e.id, Rest)};`;
  });

  return [trace, rows()];
}

/**
 * Calls ops on the current entity in filtered lists of storages, through the world and through a listed storage.
 *
 * @returns What the calls read, and the rows they left.
 */
export function scenario(): unknown {
  return [literal(), bound()];
}
