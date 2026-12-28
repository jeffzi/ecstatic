// rewrite-applies: mode-realloc-safe
// rewrite-applies: query-target-hoisted
// rewrite-applies: component-guard
// rewrite-applies: storage-presence
import {
  archetype,
  component,
  createWorld,
  get,
  query,
  register,
  spawn,
  spawnMany,
} from "ecstatic";

const Spot = component("KelpSpot", { x: 0 });
const Leaf = component("KelpLeaf", { size: 0 });

/**
 * Runs a pass over a literal of module-level components in a body with a hazard point, which compiles
 * realloc-safe. Leaf is required in one storage and optional in another, and the pass spawns past the
 * capacity of both, which replaces their columns and the flags of the matcher; the rows it adds are
 * not visited, and every write lands in the columns growth put in place.
 *
 * @returns What the pass visited, the Leaf size of each row it visited, and the row counts.
 */
export function scenario(): unknown {
  const world = createWorld();
  const always = register(world, archetype([Spot, Leaf]));
  const sometimes = register(world, archetype([Spot], [Leaf]));
  const ids = [
    spawn(always, { KelpSpot: { x: 1 }, KelpLeaf: { size: 1 } }),
    spawn(always, { KelpSpot: { x: 2 }, KelpLeaf: { size: 2 } }),
    spawn(sometimes, { KelpSpot: { x: 3 }, KelpLeaf: { size: 3 } }),
    spawn(sometimes, { KelpSpot: { x: 5 }, KelpLeaf: { size: 5 } }),
  ];
  spawn(sometimes, { KelpSpot: { x: 6 } });
  const grown: number[] = [];

  query(world, [Spot, Leaf], (e) => {
    grown.push(e.KelpSpot.x);
    if (e.KelpSpot.x === 2) spawnMany(always, 40, { KelpSpot: { x: 7 } });
    if (e.KelpSpot.x === 5) spawnMany(sometimes, 40, { KelpSpot: { x: 8 } });
    e.KelpLeaf.size += 10;
  });

  return {
    grown,
    sizes: ids.map((id) => get(world, id, Leaf.size)),
    rows: [always.n, sometimes.n],
  };
}
