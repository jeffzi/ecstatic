// rewrite-applies: storage-list
// rewrite-applies: filter-masked
// rewrite-applies: filter-skip
// rewrite-applies: filter-trivial
// rewrite-applies: filter-element-guard
// rewrite-applies: filter-runtime
// rewrite-applies: filter-runtime-object
import {
  archetype,
  component,
  createWorld,
  each,
  type EachFilter,
  register,
  spawn,
} from "ecstatic";

const Spot = component("LedgerSpot", { x: 0 });
const Seal = component("LedgerSeal");
const Page = component("LedgerPage");

/** Records `label` in `trace`, then returns `value`. */
type Pick = <T>(label: string, value: T) => T;

/** Storages that hold a seal as optional, lack it, and require it, with one sealed row or one row each. */
function shelves() {
  const world = createWorld();
  const loose = register(world, archetype([Spot], [Seal]));
  const paged = register(world, archetype([Spot, Page]));
  const sealed = register(world, archetype([Spot, Seal]));
  spawn(loose, { LedgerSpot: { x: 1 }, LedgerSeal: true });
  spawn(loose, { LedgerSpot: { x: 2 } });
  spawn(paged, { LedgerSpot: { x: 3 } });
  spawn(sealed, { LedgerSpot: { x: 4 } });
  return { loose, paged, sealed };
}

/** Runs `call` and records what it throws. */
function attempt(trace: unknown[], call: () => void): void {
  try {
    call();
  } catch (error) {
    trace.push(error instanceof Error ? `${error.constructor.name}: ${error.message}` : error);
  }
}

/** Writes the filter's elements in the call: a call, and a getter, among them. */
function literal(trace: unknown[], pick: Pick): void {
  const { loose, paged, sealed } = shelves();
  const parts = {
    get seal(): typeof Seal {
      trace.push("get seal");
      return Seal;
    },
  };

  for (const round of [1, 2]) {
    trace.push("round", round);
    each(
      [pick("loose", loose), pick("paged", paged), pick("sealed", sealed)],
      { none: [pick("none", Page)], all: [parts.seal, pick("all", Spot)] },
      (e) => {
        trace.push(e.LedgerSpot.x);
      },
    );
    each([pick("skipped", paged)], { any: [pick("any", Seal)], all: [parts.seal] }, () => {
      trace.push("skipped row");
    });
    each([], { any: [pick("no storage", Page)], all: [parts.seal] }, () => {
      trace.push("row of no storage");
    });
  }
}

/** Reads a filter element from a binding in its temporal dead zone, then once the binding is initialized. */
function deadZone(trace: unknown[], pick: Pick): void {
  const { loose, paged } = shelves();
  const listed = (): void => {
    each([pick("loose", loose), pick("paged", paged)], [pick("before", Seal), late], (e) => {
      trace.push(e.LedgerSpot.x);
    });
  };
  const unlisted = (): void => {
    each([], [pick("before none", Seal), late, pick("after none", Seal)], () => {
      trace.push("row of no storage");
    });
  };
  attempt(trace, listed);
  attempt(trace, unlisted);
  const late = Spot;
  listed();
  unlisted();
}

/** Holds the filter in a binding whose axis is a getter, so each pass that resolves it shows. */
function bound(trace: unknown[], pick: Pick): void {
  const { loose, paged, sealed } = shelves();
  const filter: EachFilter = {
    get all() {
      trace.push("read all");
      return [Seal];
    },
  };

  for (const round of [1, 2]) {
    trace.push("round", round);
    each(
      [pick("loose", loose), pick("paged", paged), pick("sealed", sealed)],
      pick("filter", filter),
      (e) => {
        trace.push(e.LedgerSpot.x);
      },
    );
    each([], pick("filter of no storage", filter), () => {
      trace.push("row of no storage");
    });
  }
}

/** Gives a filter that is no object, which the call refuses before any row. */
function refused(trace: unknown[], pick: Pick): void {
  const { loose, paged } = shelves();

  for (const value of [null, 42]) {
    const filter = value as unknown as EachFilter;
    attempt(trace, () => {
      each([pick("loose", loose), pick("paged", paged)], pick("filter", filter), (e) => {
        trace.push(e.LedgerSpot.x);
      });
    });
    attempt(trace, () => {
      each([], pick("filter of no storage", filter), () => {
        trace.push("row of no storage");
      });
    });
  }
}

/**
 * Evaluates every listed storage in list order, then the filter once for the whole call, before any row: with a
 * literal filter, also in a pass its filter leaves without a row, and over a list of no storage.
 *
 * @returns Every evaluation, row, and error, in the order they happened.
 */
export function scenario(): unknown {
  const trace: unknown[] = [];
  const pick: Pick = (label, value) => {
    trace.push(label);
    return value;
  };

  literal(trace, pick);
  deadZone(trace, pick);
  bound(trace, pick);
  refused(trace, pick);

  return trace;
}
