// rewrite-applies: storage-list
// rewrite-applies: filter-masked
// rewrite-applies: filter-runtime
import {
  archetype,
  component,
  createWorld,
  each,
  type EachFilter,
  query,
  register,
  spawn,
} from "ecstatic";

const Spot = component("OrbitSpot", { x: 0 });
const Moon = component("OrbitMoon", { pull: 0 });
const Ring = component("OrbitRing");
const Dust = component("OrbitDust");

/**
 * Nests an each over a filtered list of storages in an each over one storage, in a query, and in an each over a
 * filtered list: the inner call compiles into loops that read and write the outer view, and the outer call keeps its
 * runtime call.
 *
 * @returns Each moon's pull after every call.
 */
export function scenario(): unknown {
  const world = createWorld();
  const moons = register(world, archetype([Moon], [Ring]));
  const dusty = register(world, archetype([Moon, Dust], [Ring]));
  const stones = register(world, archetype([Spot], [Ring]));
  const clouds = register(world, archetype([Spot, Dust], [Ring]));
  spawn(moons, { OrbitMoon: { pull: 1 }, OrbitRing: true });
  spawn(moons, { OrbitMoon: { pull: 2 } });
  spawn(dusty, { OrbitMoon: { pull: 3 }, OrbitRing: true });
  spawn(stones, { OrbitSpot: { x: 2 }, OrbitRing: true });
  spawn(stones, { OrbitSpot: { x: 3 } });
  spawn(clouds, { OrbitSpot: { x: 5 }, OrbitRing: true });
  const ringed: EachFilter = { all: [Ring] };
  const pulls: string[] = [];
  const note = (): void => {
    let line = "";
    each([moons, dusty], (moon) => {
      line += `${moon.OrbitMoon.pull};`;
    });
    pulls.push(line);
  };

  each(moons, (moon) => {
    each([stones, clouds], [Ring], (row) => {
      moon.OrbitMoon.pull = moon.OrbitMoon.pull * 2 + row.OrbitSpot.x;
    });
  });
  note();
  query(world, [Moon], (moon) => {
    each([clouds, stones], ringed, (row) => {
      moon.OrbitMoon.pull = moon.OrbitMoon.pull * 2 - row.OrbitSpot.x;
    });
  });
  note();
  each([moons, dusty], [Ring], (moon) => {
    each([stones, clouds], { none: [Dust] }, (row) => {
      moon.OrbitMoon.pull += row.OrbitSpot.x;
    });
  });
  note();

  return pulls;
}
