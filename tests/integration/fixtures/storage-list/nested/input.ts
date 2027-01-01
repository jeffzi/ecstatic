// rewrite-applies: storage-list
import { archetype, component, createWorld, each, get, query, register, spawn } from "ecstatic";

const Spot = component("FerrySpot", { x: 0 });
const Boat = component("FerryBoat", { load: 0 });
const Crew = component("FerryCrew", { size: 0 });
const Cargo = component("FerryCargo", { size: 0 });

/**
 * Nests an each over a list of storages in an each over one storage, in a query, and in an each over a list: the inner
 * call compiles into loops that read and write the outer view, and the outer call keeps its runtime call.
 *
 * @returns Each boat's load after every call.
 */
export function scenario(): unknown {
  const world = createWorld();
  const boats = register(world, archetype([Boat]));
  const ferries = register(world, archetype([Boat, Cargo]));
  const crews = register(world, archetype([Spot, Crew]));
  const goods = register(world, archetype([Spot, Cargo]));
  const boatIds = [1, 2].map((load) => spawn(boats, { FerryBoat: { load } }));
  const ferryId = spawn(ferries, { FerryBoat: { load: 3 } });
  spawn(crews, { FerrySpot: { x: 2 } });
  spawn(crews, { FerrySpot: { x: 3 } });
  spawn(goods, { FerrySpot: { x: 5 } });
  const loads: unknown[] = [];
  const note = (): void => {
    loads.push([
      ...boatIds.map((id) => get(boats, id, Boat.load)),
      get(ferries, ferryId, Boat.load),
    ]);
  };

  each(boats, (boat) => {
    each([crews, goods], (row) => {
      boat.FerryBoat.load = boat.FerryBoat.load * 2 + row.FerrySpot.x;
    });
  });
  note();
  query(world, [Boat], (boat) => {
    each([goods, crews], (row) => {
      boat.FerryBoat.load = boat.FerryBoat.load * 2 - row.FerrySpot.x;
    });
  });
  note();
  each([boats, ferries], (boat) => {
    each([crews, goods], (row) => {
      boat.FerryBoat.load += row.FerrySpot.x;
    });
  });
  note();

  return loads;
}
