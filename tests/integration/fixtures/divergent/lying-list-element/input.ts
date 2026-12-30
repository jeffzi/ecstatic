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
 * @param visited - Receives the x of every row the walk visits, in visit order: 1 and 2 for the truthful storage, 10
 *   and 11 for the lying one.
 */
export function visit(visited: number[]): void {
  const { plain, lying } = quarry();

  each([plain, lying, plain], (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/**
 * The storages a walk lists, of two rows each: `plain`, whose x is 1 and 2, and `real`, whose x is 10 and 11. `lying`
 * is `real` through a cast that claims another shape.
 */
interface Quarry {
  readonly plain: Storage<typeof Plain>;
  readonly real: Storage<typeof RealShape>;
  readonly lying: Storage<typeof ClaimedShape>;
}

function quarry(): Quarry {
  const world = createWorld();
  const plain = register(world, Plain);
  const real = register(world, RealShape);
  for (const x of [1, 2]) spawn(plain, { QuarryStone: { x } });
  for (const x of [10, 11]) spawn(real, { QuarryStone: { x } });
  return { plain, real, lying: real as unknown as Storage<typeof ClaimedShape> };
}

/**
 * Walks a truthfully typed storage, then one that a cast claims another shape for, under a literal filter that no row
 * of the claimed shape satisfies.
 *
 * @param visited - Receives the x of every row the walk visits, in visit order.
 */
export function visitSkipped(visited: number[]): void {
  const { plain, lying } = quarry();

  each([plain, lying, plain], { none: [Claimed] }, (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/**
 * Walks a truthfully typed storage, then one that a cast claims another shape for, under a filter held in a binding.
 *
 * @param visited - Receives the x of every row the walk visits, and 0 each time a pass reads the filter.
 */
export function visitBound(visited: number[]): void {
  const { plain, lying } = quarry();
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
 * @param visited - Receives the x of every row the walk visits, in visit order.
 */
export function visitLyingFilter(visited: number[]): void {
  const { plain, real } = quarry();
  const lie = Real as unknown as typeof Claimed;

  each([plain, real], { none: [lie] }, (e) => {
    visited.push(e.QuarryStone.x);
  });
}

/** What a walk left: the message of the error it threw, the x of each original row, and the later storage's row count. */
export interface ListOutcome {
  readonly error: string | undefined;
  readonly xs: number[];
  readonly rows: number;
}

/**
 * Walks two storages. The first row visited in the second one spawns into that storage, between two writes, through a
 * cast that claims a shape neither storage has.
 *
 * @returns What the walk left.
 */
export function spawnThroughLie(): ListOutcome {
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
      if (e.QuarryStone.x === 104) spawn(lie);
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
