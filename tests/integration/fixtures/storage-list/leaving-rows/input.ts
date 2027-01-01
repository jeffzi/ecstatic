// rewrite-applies: storage-list
// rewrite-applies: return-labeled
// rewrite-applies: user-label-renamed
// rewrite-applies: var-to-let
// rewrite-applies: closure
// rewrite-applies: throw
import { archetype, component, createWorld, each, register, spawn, type Storage } from "ecstatic";

const Spot = component("FernSpot", { x: 0 });
const Leaf = component("FernLeaf", { y: 0 });
const Bare = archetype([Spot]);
const Leafy = archetype([Spot, Leaf]);

/** Two storages of two rows each, of different shapes. */
interface Ferns {
  readonly bare: Storage<typeof Bare>;
  readonly leafy: Storage<typeof Leafy>;
}

function ferns(): Ferns {
  const world = createWorld();
  const bare = register(world, Bare);
  const leafy = register(world, Leafy);
  for (const x of [1, 2]) spawn(bare, { FernSpot: { x } });
  for (const x of [3, 4]) spawn(leafy, { FernSpot: { x } });
  return { bare, leafy };
}

/** Leaves rows with a `return` from inside a loop, beside labels, a `var` binding and a closure of each row. */
function returned(): unknown {
  const { bare, leafy } = ferns();
  const seen: string[] = [];
  const kept: (() => number | undefined)[] = [];

  outer: for (let pass = 0; pass < 2; pass++) {
    // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
    each([bare, leafy], (e) => {
      seen.push(typeof held);
      // oxlint-disable-next-line no-var -- a body var is the behavior under test
      var held: number | undefined = e.FernSpot.x;
      outer: for (let a = 0; a < 3; a++) {
        for (let b = 0; b < 3; b++) {
          if (b === 1) continue outer;
          if (a === 2) break outer;
          if (held % 2 === 0 && a === 1) return;
          seen.push(`${pass}:${held}:${a}${b}`);
        }
      }
      kept.push(() => held);
    });
    if (pass === 0) continue outer;
    break outer;
  }

  return [seen, kept.map((read) => read())];
}

/** Leaves the call with a `throw` in the second of three passes. */
function thrown(): unknown {
  const { bare, leafy } = ferns();
  const visited: number[] = [];

  try {
    each([bare, leafy, bare], (e) => {
      visited.push(e.FernSpot.x);
      if (e.FernSpot.x === 4) throw new RangeError("stop");
    });
  } catch (error) {
    return [visited, error instanceof RangeError ? error.message : "other"];
  }

  return [visited, "none"];
}

/**
 * Leaves rows, and then a whole call, early in lists of storages.
 *
 * @returns What each row recorded, in visit order, what the closures read after the loop, and what left the last call.
 */
export function scenario(): unknown {
  return [returned(), thrown()];
}
