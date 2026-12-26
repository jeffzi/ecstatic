// rewrite-applies: row-has
// rewrite-applies: row-enable-values
// rewrite-applies: row-get-required
// rewrite-applies: row-set-required
// rewrite-applies: row-world-form
import {
  archetype,
  component,
  createWorld,
  despawn,
  each,
  enable,
  get,
  has,
  register,
  set,
  spawn,
} from "ecstatic";

const Spot = component("TwinSpot", { x: 0 });
const Halo = component("TwinHalo", { glow: 0 });
const Twin = archetype([Spot], [Halo]);

/**
 * Calls ops on the current entity's id in another world, whose entities have the same ids, and in a world that
 * changes from row to row. Each call reaches the entity of the world it is given.
 *
 * @returns What the calls read, and the fields of both worlds' entities.
 */
export function scenario(): unknown {
  const near = createWorld();
  const far = createWorld();
  const storage = register(near, Twin);
  const others = register(far, Twin);
  const ids = [1, 2, 3].map((x) => {
    spawn(others, { TwinSpot: { x: x * 100 } });
    return spawn(storage, { TwinSpot: { x }, TwinHalo: { glow: x } });
  });
  let trace = "";
  let ours = false;

  each(storage, (e) => {
    ours = !ours;
    trace += `${get(far, e.id, Spot.x)},${has(far, e.id, Halo)},`;
    trace += `${get(ours ? near : far, e.id, Spot.x)},${has(ours ? near : far, e.id, Halo)};`;
    set(far, e.id, Spot.x, e.TwinSpot.x);
    enable(far, e.id, Halo, { glow: 7 });
  });

  each(storage, (e) => {
    if (e.TwinSpot.x === 2) despawn(far, e.id);
  });

  const left: unknown[] = [];
  each(others, (e) => {
    left.push(ids.indexOf(e.id), e.TwinSpot.x, e.TwinHalo?.glow);
  });

  return {
    trace,
    left,
    rows: ids.map((id) => [get(storage, id, Spot.x), get(storage, id, Halo.glow)]),
  };
}
