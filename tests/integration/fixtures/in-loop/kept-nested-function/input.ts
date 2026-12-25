import {
  archetype,
  component,
  createWorld,
  each,
  has,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("LaterSpot", { x: 0 });
const Mark = component("LaterMark");
const Later = archetype([Spot], [Mark]);

/** A storage of two rows, the first one marked. */
function filled(): Storage<typeof Later> {
  const storage = register(createWorld(), Later);
  spawn(storage, { LaterSpot: { x: 1 }, LaterMark: true });
  spawn(storage, { LaterSpot: { x: 2 } });
  return storage;
}

/** Tests the current entity in a function the body calls: the view escapes into it, so the loop stays as written. */
function inFunction(): boolean[] {
  const storage = filled();
  const marked: boolean[] = [];
  // expect-diagnostic: 99918 VIEW_ESCAPES 3 `line 30, column 37: a reference from a nested function`
  each(storage, (e) => {
    const test = () => has(storage, e.id, Mark);
    marked.push(test());
  });

  return marked;
}

/** Tests the outer loop's current entity in the callback of an inner loop. */
function inInnerLoop(): number {
  const outer = filled();
  const inner = filled();
  let sum = 0;
  each(outer, (e) => {
    each(inner, (o) => {
      if (has(outer, e.id, Mark)) sum += o.LaterSpot.x;
    });
  });
  return sum;
}

/**
 * Tests the current entity in functions nested in the body, which could also run after the pass.
 *
 * @returns Whether each row is marked, in visit order, and the sum the inner loop reached.
 */
export function scenario(): unknown {
  return [inFunction(), inInnerLoop()];
}
