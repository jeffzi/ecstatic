// rewrite-applies: storage-list
// rewrite-applies: mode-hoisted
import { archetype, component, createWorld, each, get, register, spawn } from "ecstatic";

const Spot = component("HarborSpot", { x: 0 });
const Mast = component("HarborMast", { height: 0 });
const Keel = component("HarborKeel", { depth: 0 });

/**
 * Visits lists of no storage, one, two, and three, a list that names one storage twice, whose second pass sees what
 * the first one wrote, and a list whose middle storage is empty.
 *
 * @returns The x of each row every call visited, in visit order, then the x of the rows visited twice.
 */
export function scenario(): unknown {
  const world = createWorld();
  const rafts = register(world, archetype([Spot]));
  const sloops = register(world, archetype([Spot, Mast]));
  const barges = register(world, archetype([Spot, Keel]));
  const idle = register(world, archetype([Spot, Mast, Keel]));
  const ids = [1, 2].map((x) => spawn(rafts, { HarborSpot: { x } }));
  for (const x of [3, 4, 5]) spawn(sloops, { HarborSpot: { x } });
  spawn(barges, { HarborSpot: { x: 6 } });
  let none = 0;
  let one = "";
  let two = "";
  let three = "";
  let twice = "";
  let gap = "";

  each([], () => {
    none += 1;
  });
  each([sloops], (e) => {
    one += `${e.HarborSpot.x};`;
  });
  each([rafts, sloops], (e) => {
    two += `${e.HarborSpot.x};`;
  });
  each([sloops, barges, rafts], (e) => {
    three += `${e.HarborSpot.x};`;
  });
  each([rafts, rafts], (e) => {
    twice += `${e.HarborSpot.x};`;
    e.HarborSpot.x += 10;
  });
  each([rafts, idle, barges], (e) => {
    gap += `${e.HarborSpot.x};`;
  });

  return { none, one, two, three, twice, gap, xs: ids.map((id) => get(rafts, id, Spot.x)) };
}
