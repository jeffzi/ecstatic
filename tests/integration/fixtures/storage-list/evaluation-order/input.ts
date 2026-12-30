// rewrite-applies: storage-list
import { archetype, component, createWorld, each, register, spawn } from "ecstatic";

const Spot = component("QueueSpot", { x: 0 });
const Tail = component("QueueTail", { y: 0 });

/**
 * Lists storages through calls that record when they run. In turn: the second element spawns into the storage the first
 * one named, the callback reassigns the variables the list was read from, and the last element throws.
 *
 * @returns What each element and row recorded, in the order they ran.
 */
export function scenario(): unknown {
  const world = createWorld();
  const heads = register(world, archetype([Spot]));
  const tails = register(world, archetype([Spot, Tail]));
  spawn(heads, { QueueSpot: { x: 1 } });
  spawn(tails, { QueueSpot: { x: 10 } });
  const trace: unknown[] = [];
  const pick = <T>(label: string, storage: T): T => {
    trace.push(label);
    return storage;
  };
  const pickAfterSpawn = (): typeof tails => {
    trace.push("spawned");
    spawn(heads, { QueueSpot: { x: 2 } });
    return tails;
  };
  const fail = (): typeof tails => {
    trace.push("failed");
    throw new RangeError("no storage");
  };

  each([pick("first", heads), pickAfterSpawn(), pick("last", heads)], (e) => {
    trace.push(e.QueueSpot.x);
  });

  let first = heads;
  let second = heads;
  const others = register(createWorld(), archetype([Spot]));
  each([first, second], (e) => {
    first = others;
    second = others;
    trace.push(e.QueueSpot.x);
  });
  trace.push(first === others, second === others);

  try {
    each([pick("before", heads), fail()], (e) => {
      trace.push(e.QueueSpot.x);
    });
  } catch (error) {
    trace.push(error instanceof RangeError);
  }

  return trace;
}
