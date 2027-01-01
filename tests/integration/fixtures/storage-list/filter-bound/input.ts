// rewrite-applies: storage-list
// rewrite-applies: absent-presence
// rewrite-applies: absent-field
// rewrite-applies: filter-runtime
// rewrite-applies: filter-runtime-object
// rewrite-applies: filter-runtime-array
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  type EachFilter,
  register,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("LoomSpot", { x: 0 });
const Dye = component("LoomDye", { shade: 0, fast: false });
const Knot = component("LoomKnot");
const Dyed = archetype([Spot, Dye]);
const Either = archetype([Spot], [Knot, Dye]);
const Bare = archetype([Spot]);

/** A row whose dye some listed storage may lack, which the type of the list's own view leaves out. */
interface LoomView {
  readonly LoomSpot: { x: number };
  readonly LoomDye?: { shade: number; fast: boolean } | undefined;
}

/** Storages that require a dye, hold it as optional on one row of two, and lack it. */
interface Loom {
  readonly dyed: Storage<typeof Dyed>;
  readonly either: Storage<typeof Either>;
  readonly bare: Storage<typeof Bare>;
}

function loom(): Loom {
  const world = createWorld();
  const dyed = register(world, Dyed);
  const either = register(world, Either);
  const bare = register(world, Bare);
  spawn(dyed, { LoomSpot: { x: 1 }, LoomDye: { shade: 10, fast: true } });
  spawn(either, { LoomSpot: { x: 2 }, LoomDye: { shade: 20 } });
  spawn(either, { LoomSpot: { x: 3 }, LoomKnot: true });
  spawn(bare, { LoomSpot: { x: 4 } });
  return { dyed, either, bare };
}

/** The masks of every matcher `storage` holds, in the order they were registered. */
function masks(storage: Pick<Storage, "matchers">): number[][] {
  return storage.matchers.map((m) => [m.allMask, m.anyMask, m.noneMask]);
}

/** Uses the dye in every form that has a lowering, in the rows `filter` leaves. */
function used({ dyed, either, bare }: Loom, filter: EachFilter): string {
  let trace = "";
  // fallow-ignore-next-line complexity -- the callback packs the forms under test into one body
  each([dyed, either, bare], filter, (e: LoomView) => {
    trace += `|${e.LoomSpot.x},${e.LoomDye === undefined},${e.LoomDye?.shade}`;
    const held = e.LoomDye;
    // oxlint-disable-next-line typescript/strict-boolean-expressions -- testing an optional slot is the lowering under test
    if (held) trace += `,${held.shade}`;
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the read under test
      trace += `,${e.LoomDye!.fast}`;
    } catch (error) {
      trace += error instanceof TypeError ? ",no read" : ",thrown";
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the write under test
      e.LoomDye!.shade += 1;
    } catch (error) {
      trace += error instanceof TypeError ? ",no write" : ",thrown";
    }
    try {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-null slot of an absent component is the pattern under test
      const { shade, fast } = e.LoomDye!;
      trace += `,${shade},${fast}`;
    } catch (error) {
      trace += error instanceof TypeError ? ",no pattern" : ",thrown";
    }
  });
  return trace;
}

/** Runs one call site under filters that every row, some rows, and no row of a storage satisfy. */
function filtered(): unknown {
  const storages = loom();
  const filters: EachFilter[] = [{ all: [Spot] }, { none: [Knot] }, { any: [Dye, Knot] }];

  return [
    ...filters.map((filter) => used(storages, filter)),
    [storages.dyed, storages.either, storages.bare].map(masks),
  ];
}

/** Records the matchers of every listed storage, two of them without rows, as each row runs. */
function registered(): unknown {
  const { either } = loom();
  const idle = register(createWorld(), Either);
  const last = register(createWorld(), Either);
  const filter: EachFilter = { any: [Dye, Knot] };
  const trace: unknown[] = [];

  each([idle, either, last], filter, (e) => {
    trace.push(e.LoomSpot.x, [idle, either, last].map(masks));
  });

  return [trace, [idle, either, last].map(masks)];
}

/** Edits the filter, and reassigns the variable that held it, between the passes. */
function editedBetweenPasses(): unknown {
  const { either } = loom();
  const all: [typeof Dye | typeof Knot] = [Dye];
  const knotted: [typeof Dye | typeof Knot] = [Knot];
  let filter: readonly [typeof Dye | typeof Knot] = all;
  let visited = "";

  each([either, either, either], filter, (e) => {
    visited += `${e.LoomSpot.x};`;
    if (filter === all) all[0] = Knot;
    else all[0] = Dye;
    filter = knotted;
  });

  return [visited, filter === knotted, masks(either)];
}

/** Lists one storage twice, whose first pass leaves the second one no row. */
function listedTwice(): unknown {
  const { either } = loom();
  const filter: EachFilter = { all: [Dye] };
  let visited = "";

  each([either, either], filter, (e) => {
    visited += `${e.LoomSpot.x};`;
    disable(either, e.id, Dye);
  });

  return [visited, masks(either)];
}

/**
 * Filters lists of storages by values held in bindings, which every pass resolves against its own storage as it starts.
 *
 * @returns What each row recorded, in visit order, and the matchers the storages hold.
 */
export function scenario(): unknown {
  return [filtered(), registered(), editedBetweenPasses(), listedTwice()];
}
