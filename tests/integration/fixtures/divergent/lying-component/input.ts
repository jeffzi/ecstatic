import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  type EntityId,
  get,
  has,
  register,
  relation,
  set,
  spawn,
  type Storage,
  type World,
} from "ecstatic";

const Spot = component("MaskedSpot", { x: 0 });
const Hull = component("MaskedHull", { hp: 0 });
const Sail = component("MaskedSail", { hp: 0 });
const Reef = component("MaskedReef", { hp: 0 });
const Tow = relation("MaskedTow", { hp: 0 });

const Ship = archetype([Spot], [Hull, Sail]);

/** Each descriptor a walk can name through a cast that claims `Hull`: one the storage holds, one it lacks, and a relation. */
const LIES = {
  held: Sail as unknown as typeof Hull,
  absent: Reef as unknown as typeof Hull,
  relation: Tow as unknown as typeof Hull,
};

/** What a walk left: the message of the error it threw, what it read, and the state of the ship's two components. */
export interface Outcome {
  readonly error: string | undefined;
  readonly read: string;
  readonly hull: boolean;
  readonly sail: boolean;
  readonly hp: number;
}

/** A world and its storage of one ship whose hull is enabled with 1 hp and whose sail is disabled, with the ship's id. */
function setup(): { world: World; ships: Storage<typeof Ship>; id: EntityId } {
  const world = createWorld();
  const ships = register(world, Ship);
  const id = spawn(ships, { MaskedHull: { hp: 1 } });
  return { world, ships, id };
}

/**
 * Runs `walk`, catching what it throws.
 *
 * @param ships - The storage `walk` iterates.
 * @param id - The id of the one ship.
 * @param walk - The walk, which returns what it read.
 * @returns What the walk left.
 */
function outcome(ships: Storage<typeof Ship>, id: EntityId, walk: () => string): Outcome {
  let error: string | undefined;
  let read = "";
  try {
    read = walk();
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "thrown";
  }
  const hull = has(ships, id, Hull);
  return {
    error,
    read,
    hull,
    sail: has(ships, id, Sail),
    hp: hull ? get(ships, id, Hull.hp) : 0,
  };
}

/** Tests the component named through `lie` on the current entity. */
export function hasThroughLie(lie: keyof typeof LIES): Outcome {
  const { ships, id } = setup();
  const claimed = LIES[lie];
  return outcome(ships, id, () => {
    let read = "";
    each(ships, (e) => {
      read += `${has(ships, e.id, claimed)}`;
    });
    return read;
  });
}

/** Disables the component named through `lie` on the current entity. */
export function disableThroughLie(lie: keyof typeof LIES): Outcome {
  const { ships, id } = setup();
  const claimed = LIES[lie];
  return outcome(ships, id, () => {
    each(ships, (e) => {
      disable(ships, e.id, claimed);
    });
    return "";
  });
}

/** Reads a field of the component named through `lie` on the current entity. */
export function getThroughLie(lie: keyof typeof LIES): Outcome {
  const { world, ships, id } = setup();
  const claimed = LIES[lie];
  return outcome(ships, id, () => {
    let read = "";
    each(ships, (e) => {
      read += `${get(world, e.id, claimed.hp)}`;
    });
    return read;
  });
}

/** Writes a field of the component named through `lie` on the current entity. */
export function setThroughLie(lie: keyof typeof LIES): Outcome {
  const { ships, id } = setup();
  const claimed = LIES[lie];
  return outcome(ships, id, () => {
    each(ships, (e) => {
      set(ships, e.id, claimed.hp, 9);
    });
    return "";
  });
}
