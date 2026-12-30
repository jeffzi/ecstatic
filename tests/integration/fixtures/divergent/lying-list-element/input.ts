import {
  archetype,
  component,
  createWorld,
  each,
  type EachFilter,
  get,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Stone = component("QuarryStone", { x: 0 });
const Real = component("QuarryReal", { a: 0 });
const Claimed = component("QuarryClaimed", { b: 0 });
const Other = component("QuarryOther", { y: 0 });

const Plain = archetype([Stone]);
const RealShape = archetype([Stone, Real]);
const ClaimedShape = archetype([Stone, Claimed]);
const OtherShape = archetype([Other]);

/**
 * Walks a truthfully typed storage, one that a cast claims another shape for, then the first one again.
 *
 * @param rows - How many rows the lying storage holds when the walk runs.
 * @param visited - Receives the x of every row the walk visits, in visit order: 1 and 2 for the truthful storage, 10
 *   and up for the lying one.
 */
export function visit(rows: number, visited: number[]): void {
  const world = createWorld();
  const plain = register(world, Plain);
  const real = register(world, RealShape);
  for (const x of [1, 2]) spawn(plain, { QuarryStone: { x } });
  for (let k = 0; k < rows; k++) spawn(real, { QuarryStone: { x: 10 + k } });
  const lying = real as unknown as Storage<typeof ClaimedShape>;

  each([plain, lying, plain], (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/** The storages a filtered walk lists: a truthful one of two rows, whose x is 1 and 2, and one of `rows`, from 10 up. */
function quarry(rows: number) {
  const world = createWorld();
  const plain = register(world, Plain);
  const real = register(world, RealShape);
  for (const x of [1, 2]) spawn(plain, { QuarryStone: { x } });
  for (let k = 0; k < rows; k++) spawn(real, { QuarryStone: { x: 10 + k } });
  return { plain, real, lying: real as unknown as Storage<typeof ClaimedShape> };
}

/**
 * Walks a truthfully typed storage, then one that a cast claims another shape for, under a literal filter that no row
 * of the claimed shape satisfies.
 *
 * @param rows - How many rows the lying storage holds.
 * @param visited - Receives the x of every row the walk visits, in visit order.
 */
export function visitSkipped(rows: number, visited: number[]): void {
  const { plain, lying } = quarry(rows);

  each([plain, lying, plain], { none: [Claimed] }, (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/**
 * Walks a truthfully typed storage, then one that a cast claims another shape for, under a filter held in a binding.
 *
 * @param rows - How many rows the lying storage holds.
 * @param visited - Receives the x of every row the walk visits, and 0 each time a pass reads the filter.
 */
export function visitBound(rows: number, visited: number[]): void {
  const { plain, lying } = quarry(rows);
  const filter: EachFilter = {
    get all() {
      visited.push(0);
      return [Stone];
    },
  };

  each([plain, lying, plain], filter, (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/**
 * Walks two storages under a literal filter whose element claims a component neither holds and is one that `real`
 * holds.
 *
 * @param agreesFirst - Whether the storage the claim is true of is listed first.
 * @param visited - Receives the x of every row the walk visits, in visit order.
 */
export function visitLyingFilter(agreesFirst: boolean, visited: number[]): void {
  const { plain, real } = quarry(2);
  const lie = Real as unknown as typeof Claimed;

  if (agreesFirst) {
    each([plain, real], { none: [lie] }, (e) => {
      visited.push(e.QuarryStone.x);
    });
  } else {
    each([real, plain], { none: [lie] }, (e) => {
      visited.push(e.QuarryStone.x);
    });
  }
}

/** What a walk left: the message of the error it threw, the x of each original row, and the later storage's row count. */
export interface ListOutcome {
  readonly error: string | undefined;
  readonly xs: number[];
  readonly rows: number;
}

/**
 * Walks two storages, spawning into the second through a cast that claims a shape neither has, between two writes.
 *
 * @param x - The x, after the first write, of the row that spawns: 101 or 102 in the first storage, 103 or 104 in the
 *   second.
 * @returns What the walk left.
 */
export function spawnThroughLie(x: number): ListOutcome {
  const world = createWorld();
  const plain = register(world, Plain);
  const real = register(world, RealShape);
  const plainIds = [1, 2].map((start) => spawn(plain, { QuarryStone: { x: start } }));
  const realIds = [3, 4].map((start) => spawn(real, { QuarryStone: { x: start } }));
  const lie = real as unknown as Storage<typeof OtherShape>;
  let error: string | undefined;

  try {
    each([plain, real], (e) => {
      e.QuarryStone.x += 100;
      if (e.QuarryStone.x === x) spawn(lie);
      e.QuarryStone.x += 1000;
    });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "thrown";
  }

  return {
    error,
    xs: [
      ...plainIds.map((id) => get(plain, id, Stone.x)),
      ...realIds.map((id) => get(real, id, Stone.x)),
    ],
    rows: real.n,
  };
}
