import { archetype, component, createWorld, register, spawn, type Storage } from "ecstatic";

const Spot = component("PrismSpot", { x: 0 });
/** Must hold data: `input.ts` declares `PrismBadge` as a tag, and one list has to mix the two kinds. */
const Badge = component("PrismBadge", { rank: 0 });
/** Must hold a number: `input.ts` declares `full` as a boolean, and one list has to mix the two kinds. */
const Gauge = component("PrismGauge", { full: 7 });

const Twin = archetype([Spot, Gauge], [Badge]);

/** A storage of two rows, the first of which holds a badge. */
export function twins(): Storage<typeof Twin> {
  const storage = register(createWorld(), Twin);
  spawn(storage, { PrismSpot: { x: 1 }, PrismBadge: { rank: 5 } });
  spawn(storage, { PrismSpot: { x: 2 }, PrismGauge: { full: 0 } });
  return storage;
}
