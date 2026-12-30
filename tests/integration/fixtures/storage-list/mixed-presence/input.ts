// rewrite-applies: storage-list
// rewrite-applies: absent-presence
// rewrite-applies: absent-field
// rewrite-applies: mode-hoisted
// rewrite-applies: mode-realloc-safe
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  type EntityId,
  get,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("DuneSpot", { x: 0 });
const Shell = component("DuneShell", { hp: 0, shut: false });
const Wet = component("DuneWet");
const Shelled = archetype([Spot, Shell, Wet]);
const Either = archetype([Spot], [Wet, Shell]);
const Bare = archetype([Spot]);

/** A row whose shell and wetness some listed storage may lack, which the type of the list's own view leaves out. */
interface DuneView {
  readonly id: EntityId;
  readonly DuneSpot: { x: number };
  readonly DuneShell?: { hp: number; shut: boolean } | undefined;
  readonly DuneWet?: true | undefined;
}

/** The constructor name of `error`, or its type when it is no `Error`. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/** Storages that require a shell, hold it as optional on one row of two, and lack it, with the ids of the shelled rows. */
interface Dunes {
  readonly shelled: Storage<typeof Shelled>;
  readonly either: Storage<typeof Either>;
  readonly bare: Storage<typeof Bare>;
  readonly required: EntityId;
  readonly optional: EntityId;
}

function dunes(): Dunes {
  const world = createWorld();
  const shelled = register(world, Shelled);
  const either = register(world, Either);
  const bare = register(world, Bare);
  const required = spawn(shelled, { DuneSpot: { x: 1 }, DuneShell: { hp: 10, shut: true } });
  const optional = spawn(either, { DuneSpot: { x: 2 }, DuneShell: { hp: 20 } });
  spawn(either, { DuneSpot: { x: 3 }, DuneWet: true });
  spawn(bare, { DuneSpot: { x: 4 } });
  return { shelled, either, bare, required, optional };
}

/** Uses the shell in every form that has a lowering, in a body the optimizer hoists columns for. */
function hoisted(): unknown {
  const { shelled, either, bare, required, optional } = dunes();
  let trace = "";
  // Nested as they are caught: naming an error, or pushing it to an array, would keep the columns from being hoisted.
  let thrown: unknown[] = [];

  // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
  each([shelled, either, bare], (e: DuneView) => {
    trace += `|${e.DuneSpot.x},${e.DuneShell?.hp},${e.DuneShell?.shut},${e.DuneWet}`;
    trace += `,${e.DuneShell === undefined},${e.DuneShell !== undefined}`;
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a strict comparison with null is the lowering under test
    trace += `,${e.DuneShell === null}`;
    const held = e.DuneShell;
    // oxlint-disable-next-line typescript/strict-boolean-expressions -- testing an optional slot is the lowering under test
    if (held) {
      held.hp += 1;
      held.shut = !held.shut;
      trace += `,${held.hp},${held.shut}`;
    }
    if (!e.DuneWet) trace += ",dry";
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the read under test
      trace += `,${e.DuneShell!.hp}`;
    } catch (error) {
      trace += ",no read";
      thrown = [thrown, error];
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the write under test
      e.DuneShell!.hp = 50;
    } catch (error) {
      trace += ",no write";
      thrown = [thrown, error];
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the pattern under test
      const { hp, shut: closed } = e.DuneShell!;
      trace += `,${hp},${closed}`;
    } catch (error) {
      trace += ",no pattern";
      thrown = [thrown, error];
    }
  });

  return [
    trace,
    thrown.flat(Infinity).map(nameOf),
    get(shelled, required, Shell.hp),
    get(either, optional, Shell.hp),
  ];
}

/** Uses the shell beside calls that could grow a storage, and names the errors its uses throw. */
function reallocSafe(): unknown {
  const { shelled, either, bare, required, optional } = dunes();
  const trace: unknown[] = [];

  // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
  each([bare, either, shelled], (e: DuneView) => {
    trace.push(e.DuneSpot.x, e.DuneShell?.hp, e.DuneWet, e.DuneShell == null);
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the read under test
      trace.push(e.DuneShell!.shut);
    } catch (error) {
      trace.push("read", nameOf(error));
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the write under test
      e.DuneShell!.hp += trace.push("added");
    } catch (error) {
      trace.push("add", nameOf(error));
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the write under test
      e.DuneShell!.hp = trace.push("stored");
    } catch (error) {
      trace.push("store", nameOf(error));
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the update under test
      e.DuneShell!.hp++;
    } catch (error) {
      trace.push("update", nameOf(error));
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-useless-default-assignment -- a non-null slot of an absent component, and a default no row reaches, are the pattern under test
      const { hp = trace.push("default"), shut } = e.DuneShell!;
      trace.push(hp, shut);
    } catch (error) {
      trace.push("pattern", nameOf(error));
    }
  });

  return [trace, get(shelled, required, Shell.hp), get(either, optional, Shell.hp)];
}

/** Reads a shell where no row lacks one: under a test of its presence, and over a storage without rows. */
function unreached(): unknown {
  const { shelled, either, bare } = dunes();
  const vacant = register(createWorld(), Bare);
  let guarded = "";
  let direct = "";

  each([bare, either, shelled], (e: DuneView) => {
    // oxlint-disable-next-line typescript/strict-boolean-expressions -- testing an optional slot is the lowering under test
    if (e.DuneShell) guarded += `${e.DuneShell.hp};`;
  });
  each([shelled, vacant], ({ DuneShell: held }: DuneView) => {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the storage that lacks the shell holds no row
    direct += `${held!.hp};`;
  });

  return [guarded, direct];
}

/** Disables the shell of the storage that holds it as optional, after which reading its field throws. */
function disabled(): unknown {
  const { shelled, either } = dunes();
  const trace: unknown[] = [];

  each([shelled, either], (e: DuneView) => {
    if (e.DuneSpot.x === 2) disable(either, e.id, Shell);
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of a disabled component is the read under test
      trace.push(e.DuneShell!.hp);
    } catch (error) {
      trace.push(nameOf(error));
    }
  });

  return trace;
}

/**
 * Lists storages that hold a component and a tag as required and as optional, and one that lacks both, which only the
 * type written on the callback's parameter lets the body name.
 *
 * @returns What each row read, in visit order, and the fields the writes left.
 */
export function scenario(): unknown {
  return [hoisted(), reallocSafe(), unreached(), disabled()];
}
