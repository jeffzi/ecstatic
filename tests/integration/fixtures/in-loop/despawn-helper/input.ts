// rewrite-applies: mode-realloc-safe
// rewrite-applies: row-despawn
import { archetype, component, createWorld, despawn, each, register, spawn } from "ecstatic";

const Spot = component("ReapSpot", { x: 0 });

/**
 * Despawns the current entity, then calls a helper that despawns the oldest one left. The loop then reaches rows
 * past the storage's count, which still name an entity that is dead or lives in another row.
 *
 * @returns The rows visited, and the entities left.
 */
export function scenario(): unknown {
  const storage = register(createWorld(), archetype([Spot]));
  const ids = Array.from({ length: 7 }, (_, x) => spawn(storage, { ReapSpot: { x } }));
  const waiting = [...ids];
  const visited: number[] = [];
  const dropOldest = (): void => {
    const oldest = waiting.shift();
    if (oldest !== undefined && waiting.length > 4) despawn(storage, oldest);
  };

  each(storage, (e) => {
    if (e.ReapSpot.x !== 3) despawn(storage, e.id);
    visited.push(ids.indexOf(e.id));
    dropOldest();
  });

  const kept: number[] = [];
  each(storage, (e) => {
    kept.push(ids.indexOf(e.id));
  });

  return { visited, kept };
}
