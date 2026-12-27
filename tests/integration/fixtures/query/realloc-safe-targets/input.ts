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

/** The target of the pass whose target is no literal, so its call stays. */
const LEAFY = [Spot, Leaf] as const;

/**
 * Runs a pass per target form, a literal over module-level components, a literal over a local one,
 * and a binding, in bodies with a hazard point: the first compiles realloc-safe, and the others keep
 * their runtime call. Leaf is required in one storage and optional in another, and the first pass
 * spawns past the capacity of both, which replaces their columns and the flags of the matcher; the
 * rows it adds are not visited by that pass, and every write lands in the columns growth put in
 * place.
 *
 * @returns What each pass visited, each original row's fields after every pass, and the row counts.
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
  const counts = { kept: 0, value: 0 };

  query(world, [Spot, Leaf], (e) => {
    grown.push(e.KelpSpot.x);
    if (e.KelpSpot.x === 2) spawnMany(always, 40, { KelpSpot: { x: 7 } });
    if (e.KelpSpot.x === 5) spawnMany(sometimes, 40, { KelpSpot: { x: 8 } });
    e.KelpLeaf.size += 10;
  });

  const local = Leaf;
  query(world, [Spot, local], (e) => {
    counts.kept += Number(e.KelpSpot.x > 0);
    e.KelpLeaf.size += 100;
  });

  query(world, LEAFY, (e) => {
    counts.value += Number(e.KelpSpot.x > 0);
    e.KelpLeaf.size *= 2;
  });

  return {
    grown,
    counts,
    sizes: ids.map((id) => get(world, id, Leaf.size)),
    rows: [always.n, sometimes.n],
  };
}
