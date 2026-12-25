// rewrite-applies: row-despawn
// rewrite-applies: row-world-form
import { archetype, component, createWorld, despawn, each, get, register, spawn } from "ecstatic";

const Spot = component("CullSpot", { x: 0 });
const Mark = component("CullMark");

/**
 * Despawns the current entity on some rows, through the storage and through its world, in an unfiltered and a
 * filtered loop. Every other entity is visited once, though each despawn moves the last row into the gap.
 *
 * @returns The rows each loop visited, and what the storage holds after both.
 */
export function scenario(): unknown {
  const world = createWorld();
  const storage = register(world, archetype([Spot], [Mark]));
  const ids = Array.from({ length: 9 }, (_, x) =>
    spawn(storage, x % 3 === 0 ? { CullSpot: { x } } : { CullSpot: { x }, CullMark: true }),
  );
  let visited = "";
  let marked = "";

  each(storage, (e) => {
    visited += `${e.CullSpot.x};`;
    if (e.CullSpot.x % 4 === 1) despawn(storage, e.id);
  });

  each(storage, { all: [Mark] }, (e) => {
    marked += `${e.CullSpot.x};`;
    if (e.CullSpot.x > 4) despawn(world, e.id);
  });

  const kept: number[] = [];
  each(storage, (e) => {
    kept.push(ids.indexOf(e.id), get(storage, e.id, Spot.x));
  });

  return { visited, marked, kept, rows: storage.n };
}
