// rewrite-applies: mode-hoisted
import {
  archetype,
  component,
  createWorld,
  each,
  get,
  has,
  hasAny,
  register,
  set,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("FormSpot", { x: 0 });
const Mark = component("FormMark");
const Seal = component("FormSeal");
const Form = archetype([Spot], [Mark, Seal]);

/**
 * Fills a storage in a world of its own with two rows, the first one marked.
 *
 * @param first - The first row's x; the second row's x is 2.
 * @returns The storage.
 */
function filled(first = 1): Storage<typeof Form> {
  const storage = register(createWorld(), Form);
  spawn(storage, { FormSpot: { x: first }, FormMark: true });
  spawn(storage, { FormSpot: { x: 2 } });
  return storage;
}

/** Tests a component where the body declares its own `NDEBUG`, beside which a call stays as written. */
function ownNdebug(): number {
  const storage = filled();
  let marked = 0;
  each(storage, (e) => {
    const NDEBUG = e.FormSpot.x === 1;
    if (has(storage, e.id, Mark) === NDEBUG) marked += 1;
  });
  return marked;
}

/** Reads through a storage bound with `let`, which the body points at another storage. */
function moving(): number {
  const spare = filled(10);
  let storage = filled();
  let sum = 0;
  each(storage, (e) => {
    sum += get(storage, e.id, Spot.x);
    storage = spare;
  });
  return sum;
}

/** Writes through a storage bound as a parameter. */
function parameter(storage: Storage<typeof Form>): number {
  let sum = 0;
  each(storage, (e) => {
    set(storage, e.id, Spot.x, e.FormSpot.x * 10);
    sum += e.FormSpot.x;
  });
  return sum;
}

/** Names the current entity by a local holding its id. */
function local(): number {
  const storage = filled();
  let sum = 0;
  each(storage, (e) => {
    const id = e.id;
    set(storage, id, Spot.x, e.FormSpot.x * 10);
    sum += e.FormSpot.x;
  });
  return sum;
}

/** Tests an array of components held in a variable. */
function heldArray(): number {
  const storage = filled();
  const both: [typeof Mark, typeof Seal] = [Mark, Seal];
  let marked = 0;
  each(storage, (e) => {
    if (hasAny(storage, e.id, both)) marked += 1;
  });
  return marked;
}

/**
 * Runs every loop whose in-loop call the rewrite leaves as written because of how the call is written.
 *
 * @returns What each loop read.
 */
export function scenario(): unknown {
  return [ownNdebug(), moving(), parameter(filled()), local(), heldArray()];
}
