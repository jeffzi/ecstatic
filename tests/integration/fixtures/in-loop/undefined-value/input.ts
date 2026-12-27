// rewrite-applies: row-set-required
// rewrite-applies: row-set-record
import { archetype, component, createWorld, each, get, ref, register, set, spawn } from "ecstatic";

const Sheet = component("LatchSheet", { count: 0, lit: false, text: "", held: ref() });
const Lamp = component("LatchLamp", { watts: 0, on: false });

/** The values a row is given. */
interface Given {
  readonly count: number;
  readonly lit: boolean;
  readonly text: string;
  readonly held: string | undefined;
}

const FULL: Given = { count: 1, lit: true, text: "new", held: "new" };
/** Values through a cast that hides that every one is `undefined`. */
const BLANK = {} as Given;

/**
 * Writes records whose values can be `undefined`, which leaves the field as it is, beside literals, which cannot.
 *
 * @returns Every field of each row after each loop.
 */
export function scenario(): unknown {
  const world = createWorld();
  const storage = register(world, archetype([Sheet], [Lamp]));
  const lamp = { watts: 40, on: true };
  const ids = [
    spawn(storage, { LatchSheet: { count: 0, text: "kept", held: "kept" }, LatchLamp: lamp }),
    spawn(storage, { LatchSheet: { count: 1, text: "kept", held: "kept" }, LatchLamp: lamp }),
  ];
  const read = (): unknown[] =>
    ids.map((id) => {
      const held = get(storage, id, Sheet.held);
      return [
        get(storage, id, Sheet.count),
        get(storage, id, Sheet.lit),
        get(storage, id, Sheet.text),
        typeof held === "function" ? "function" : held,
        get(storage, id, Lamp.watts),
        get(storage, id, Lamp.on),
      ];
    });
  const passes: unknown[] = [];

  each(storage, (e) => {
    const next = e.LatchSheet.count === 1 ? FULL : BLANK;
    set(storage, e.id, Sheet, {
      count: next.count,
      lit: next.lit,
      text: next.text,
      held: next.held,
    });
    set(storage, e.id, Lamp, { watts: 25, on: next.lit });
  });
  passes.push(read());

  each(storage, (e) => {
    set(storage, e.id, Sheet, { lit: false, text: "plain", held: { size: 1 } });
    set(storage, e.id, Lamp, { on: true, watts: 60 });
  });
  passes.push(read());

  each(storage, (e) => {
    set(storage, e.id, Sheet, { text: `row ${e.LatchSheet.count}`, held: [1] });
  });
  passes.push(read());

  each(storage, (e) => {
    set(storage, e.id, Sheet, { text: `bare`, held: () => 1 });
  });
  passes.push(read());

  each(storage, (e) => {
    set(storage, e.id, Sheet.held, e.LatchSheet.count === 1 ? "last" : undefined);
  });
  passes.push(read());

  return passes;
}
