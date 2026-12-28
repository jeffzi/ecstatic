// rewrite-applies: storage-presence
// rewrite-applies: optional-chain-read
// rewrite-applies: destructure-optional-slot
import { archetype, component, createWorld, disable, query, register, spawn } from "ecstatic";

const Spot = component("TideSpot", { x: 0 });
const Shell = component("TideShell", { hp: 0, shut: false });
const Wet = component("TideWet");

/** The constructor name of `error`, or its type when it is no `Error`. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * Reads a component and a tag that are required in one storage, optional in a second, and absent from a third,
 * then disables an optional component in the callback, after which reading its field throws.
 *
 * @returns What each row gave, row by row, for each pass.
 */
export function scenario(): unknown {
  const world = createWorld();
  const shelled = register(world, archetype([Spot, Shell]));
  const either = register(world, archetype([Spot], [Shell, Wet]));
  const bare = register(world, archetype([Spot, Wet]));
  spawn(shelled, { TideSpot: { x: 1 }, TideShell: { hp: 10, shut: true } });
  spawn(either, { TideSpot: { x: 2 }, TideShell: { hp: 20 } });
  spawn(either, { TideSpot: { x: 3 }, TideWet: true });
  spawn(bare, { TideSpot: { x: 4 } });
  const seen: unknown[] = [];
  const cracked: unknown[] = [];

  query(world, { all: [Spot], any: [Shell, Wet] }, (e) => {
    seen.push(e.TideSpot.x, e.TideShell?.hp, e.TideWet, e.TideShell === undefined);
    if (e.TideShell === undefined) return;
    const { hp, shut } = e.TideShell;
    seen.push(hp, shut);
  });

  query(world, [Shell], (e) => {
    cracked.push(e.TideShell.hp);
    if (e.TideShell.hp === 20) disable(world, e.id, Shell);
    try {
      cracked.push(e.TideShell.shut);
    } catch (error) {
      cracked.push(nameOf(error));
    }
  });

  return { seen, cracked };
}
