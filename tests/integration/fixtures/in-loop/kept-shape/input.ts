// rewrite-applies: mode-hoisted
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  enable,
  get,
  has,
  hasAny,
  register,
  relation,
  set,
  spawn,
  type Storage,
  type World,
} from "ecstatic";

const Spot = component("HoldSpot", { x: 0 });
const Mark = component("HoldMark", { ink: 0 });
const Seal = component("HoldSeal");
const Tie = relation("HoldTie");
const Bond = relation("HoldBond", { pull: 0 });
const Absent = component("HoldAbsent", { x: 0 });
/**
 * `Spot` through a cast that claims a field `z` it does not declare, so a call can name a field
 * the storage lacks.
 */
const Stretched = Spot as typeof Spot & { readonly z: typeof Spot.x };
const Hold = archetype([Spot, Bond], [Mark, Seal, Tie]);

/** A storage and its world, both holding the one entity every loop visits. */
interface Held {
  readonly world: World;
  readonly held: Storage<typeof Hold>;
}

/**
 * Runs loops over a fresh storage holding one entity.
 *
 * @param run - Runs the loops; what it throws is caught.
 * @returns The message `run` threw, if any, then what it left of the entity: its x, whether its bond still targets the
 * anchor, the bond's pull, whether `Mark` is enabled, the mark's ink when it is, and whether `Seal` is enabled.
 */
function outcome(run: (held: Held) => void): unknown {
  const world = createWorld();
  const anchor = spawn(register(world, archetype([Absent])));
  const held = register(world, Hold);
  const id = spawn(held, { HoldSpot: { x: 1 }, HoldBond: { target: anchor, pull: 2 } });
  let error: string | undefined;
  try {
    run({ world, held });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "thrown";
  }
  return [
    error,
    get(held, id, Spot.x),
    get(held, id, Bond.target) === anchor,
    get(held, id, Bond.pull),
    has(held, id, Mark),
    has(held, id, Mark) ? get(held, id, Mark.ink) : undefined,
    has(held, id, Seal),
  ];
}

/** Tests and toggles components the storage requires or lacks. */
function presence(): unknown[] {
  return [
    outcome(({ world, held }) => {
      each(held, (e) => {
        if (has(world, e.id, Spot)) e.HoldSpot.x = 5;
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        if (hasAny(world, e.id, [Mark, Absent])) e.HoldSpot.x = 5;
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        if (hasAny(world, e.id, [Mark, Spot])) e.HoldSpot.x = 5;
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        enable(world, e.id, Spot);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        disable(world, e.id, Absent);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        disable(world, e.id, Spot);
      });
    }),
  ];
}

/** Toggles a relation, and toggles through an array and a record of components. */
function toggles(): unknown[] {
  return [
    outcome(({ world, held }) => {
      each(held, (e) => {
        enable(world, e.id, Tie);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        disable(world, e.id, Tie);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        enable(world, e.id, { HoldMark: { ink: 3 }, HoldSeal: true });
      });
      each(held, (e) => {
        disable(world, e.id, [Seal]);
      });
    }),
  ];
}

/** Reads and writes a component or a field the storage lacks, and writes a relation's target. */
function access(): unknown[] {
  return [
    outcome(({ world, held }) => {
      each(held, (e) => {
        e.HoldSpot.x = get(world, e.id, Absent.x);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        set(world, e.id, Absent, { x: 5 });
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        if (get(world, e.id, Stretched.z) === 1) e.HoldSpot.x = 5;
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        // @ts-expect-error -- the runtime rejects a write to a relation's target
        set(world, e.id, Bond.target, e.id);
      });
    }),
    outcome(({ world, held }) => {
      each(held, (e) => {
        // @ts-expect-error -- the runtime rejects a write to a relation's target
        set(world, e.id, Bond, { pull: 5, target: e.id });
      });
    }),
  ];
}

/**
 * Runs every loop whose in-loop call the rewrite leaves as written because of what the storage's shape says of the
 * component or field it names.
 *
 * @returns What each loop threw, and what `outcome` read of the entity after it.
 */
export function scenario(): unknown {
  return [presence(), toggles(), access()];
}
