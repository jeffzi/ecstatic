import { archetype, component, createWorld, each, get, query, register, spawn } from "ecstatic";

const Spot = component("CoveSpot", { x: 0 });
const Boat = component("CoveBoat", { load: 0 });
const Crew = component("CoveCrew", { size: 0 });

/**
 * Nests a query in a query, an each in a query, and a query in an each: the inner call compiles into a loop that
 * reads and writes the outer view, and the outer call keeps its runtime call.
 *
 * @returns Each boat's load after every pass.
 */
export function scenario(): unknown {
  const world = createWorld();
  const boats = register(world, archetype([Spot, Boat]));
  const crews = register(world, archetype([Spot, Crew]));
  const ids = [
    spawn(boats, { CoveSpot: { x: 1 }, CoveBoat: { load: 1 } }),
    spawn(boats, { CoveSpot: { x: 2 }, CoveBoat: { load: 2 } }),
  ];
  spawn(crews, { CoveCrew: { size: 3 } });
  spawn(crews, { CoveCrew: { size: 4 } });

  query(world, [Boat], (boat) => {
    query(world, [Crew], (crew) => {
      boat.CoveBoat.load += crew.CoveCrew.size;
    });
  });
  query(world, [Boat], (boat) => {
    each(crews, (crew) => {
      boat.CoveBoat.load *= crew.CoveCrew.size;
    });
  });
  each(boats, (boat) => {
    query(world, [Crew], (crew) => {
      boat.CoveBoat.load -= crew.CoveCrew.size;
    });
  });

  return ids.map((id) => get(boats, id, Boat.load));
}
