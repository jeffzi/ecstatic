import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EscapeKind, ViewFacts } from "../../../../src/plugin/optimizer/facts.js";
import type { NodeTable } from "../../../../src/plugin/optimizer/nodes.js";
import { SPAWN_TIMEOUT_MS } from "../project.js";
import {
  CallbackProject,
  type Located,
  type LocatedUse,
  markOffset,
  nodeOffset,
  useAt,
  wantedUse,
  type WantUse,
} from "./callback-project.js";

/**
 * Declares storages whose `Shield` differs from the one of `enemies`, an optional component whose
 * `active` is boolean: a tag in `tagged`, and in `counted` a component whose `active` is a number.
 */
const SHIELD_STORAGES = `const tagged = register(createWorld(), archetype([Position, component("Shield")]));
const counted = register(
	createWorld(),
	archetype([Position], [component("Shield", { hp: 0, active: 1 })]),
);
`;

/** An expected view escape: its node starts at the first occurrence of `mark` in the case source. */
interface WantEscape {
  readonly kind: EscapeKind;
  readonly mark: string;
}

/** What a callback does with its view in one listed storage. */
interface WantView {
  readonly uses: readonly WantUse[];
  readonly escapes: readonly WantEscape[];
}

/** View facts with the start offset of each node in place of its node ID. */
interface LocatedView {
  readonly uses: readonly LocatedUse[];
  readonly escapes: readonly { readonly kind: EscapeKind; readonly offset: number }[];
}

/** A source whose loop lists its storages, with the view facts to report in order. */
interface ListCase {
  readonly name: string;
  readonly source: string;
  readonly want: readonly WantView[];
}

/** `uses` in a storage that lacks every component they name. */
function absent(uses: readonly WantUse[]): WantUse[] {
  return uses.map((use) => (use.comp === undefined ? use : { ...use, absent: true }));
}

/** Replaces the node IDs of `views` with the start offsets of those nodes in `table`. */
function viewsAt(table: NodeTable, views: readonly ViewFacts[]): LocatedView[] {
  return views.map(({ uses, escapes }) => ({
    uses: uses.map((use) => useAt(table, use)),
    escapes: escapes.map(({ kind, node }) => ({ kind, offset: nodeOffset(table, node) })),
  }));
}

/** The view facts `want` describes, located in `located`. */
function wantedViews(located: Located, want: readonly WantView[]): LocatedView[] {
  return want.map(({ uses, escapes }) => ({
    uses: uses.map((use) => wantedUse(located, use)),
    escapes: escapes.map(({ kind, mark }) => ({ kind, offset: markOffset(located, mark) })),
  }));
}

const SHARED_VIEW: WantView = {
  uses: [],
  escapes: [{ kind: "nested", mark: "e.id)" }],
};

const VELOCITY_USES: readonly WantUse[] = [
  { kind: "alias", comp: "Velocity", mark: "held = e.Velocity" },
  { kind: "field-assign", comp: "Velocity", field: "dy", mark: "held.dy", alias: true },
];

const BRACKET_USES: readonly WantUse[] = [
  { kind: "field-read", comp: "Velocity", field: "dx", mark: 'e["Velocity"].dx' },
];

const PATTERN_USES: readonly WantUse[] = [
  { kind: "destructure", mark: "{ Velocity: { dx }, Shield }" },
  { kind: "destructure", comp: "Velocity", mark: "{ dx }" },
  { kind: "field-read", comp: "Velocity", field: "dx", mark: "dx }" },
  { kind: "alias", comp: "Shield", mark: "Shield }" },
  { kind: "presence", comp: "Shield", mark: "Shield)", alias: true },
];

const MISSING_FIELD_VIEW: WantView = {
  uses: [],
  escapes: [{ kind: "key", mark: "e.Velocity.length" }],
};

const STUNNED_USES: readonly WantUse[] = [{ kind: "tag", comp: "Stunned", mark: "e.Stunned" }];

const LABEL_USES: readonly WantUse[] = [
  { kind: "field-read", comp: "Shield", field: "label", mark: "e.Shield.label" },
];

const ACTIVE_USES: readonly WantUse[] = [
  { kind: "field-assign", comp: "Shield", field: "active", mark: "e.Shield.active" },
];

const LIST_CASES: readonly ListCase[] = [
  {
    name: "a reference from a nested function",
    source: `each([enemies, marked], (e) => {
	visit(() => e.id);
});`,
    want: [SHARED_VIEW, SHARED_VIEW],
  },
  {
    name: "a data component one storage lacks",
    source: `each([enemies, marked], (e: any) => {
	const held = e.Velocity;
	held.dy += 1;
});`,
    want: [
      { uses: VELOCITY_USES, escapes: [] },
      { uses: absent(VELOCITY_USES), escapes: [] },
    ],
  },
  {
    name: "a string key for a component one storage lacks",
    source: `each([enemies, marked], (e: any) => {
	visit(e["Velocity"].dx);
});`,
    want: [
      { uses: BRACKET_USES, escapes: [] },
      { uses: absent(BRACKET_USES), escapes: [] },
    ],
  },
  {
    name: "a parameter pattern naming components one storage lacks",
    source: `each([marked, enemies], ({ Velocity: { dx }, Shield }: any) => {
	if (Shield) visit(dx);
});`,
    want: [
      { uses: absent(PATTERN_USES), escapes: [] },
      { uses: PATTERN_USES, escapes: [] },
    ],
  },
  {
    name: "the value of a tag one storage lacks",
    source: `each([linked, marked], (e: any) => {
	visit(e.Stunned);
});`,
    want: [
      { uses: absent(STUNNED_USES), escapes: [] },
      { uses: STUNNED_USES, escapes: [] },
    ],
  },
  {
    name: "a field no storage's component of the name holds",
    source: `each([enemies, marked], (e: any) => {
	visit(e.Velocity.length);
});`,
    want: [MISSING_FIELD_VIEW, MISSING_FIELD_VIEW],
  },
  {
    name: "a field one storage's component of the name lacks",
    source: `${SHIELD_STORAGES}each([counted, enemies, marked], (e: any) => {
	visit(e.Shield.label);
});`,
    want: [
      { uses: [], escapes: [{ kind: "key", mark: "e.Shield.label" }] },
      { uses: LABEL_USES, escapes: [] },
      { uses: absent(LABEL_USES), escapes: [] },
    ],
  },
  {
    name: "arithmetic on a field that is boolean in one storage alone",
    source: `${SHIELD_STORAGES}each([enemies, counted, marked], (e: any) => {
	e.Shield.active += 1;
});`,
    want: [
      { uses: [], escapes: [{ kind: "boolean-arithmetic", mark: "e.Shield.active" }] },
      { uses: ACTIVE_USES, escapes: [] },
      { uses: absent(ACTIVE_USES), escapes: [] },
    ],
  },
  {
    name: "a const bound to a component that is a tag in one storage and data in another",
    source: `${SHIELD_STORAGES}each([tagged, enemies], (e: any) => {
	const held = e.Shield;
	if (held) visit(held);
});`,
    want: [
      { uses: [{ kind: "tag", comp: "Shield", mark: "e.Shield" }], escapes: [] },
      {
        uses: [
          { kind: "alias", comp: "Shield", mark: "held = e.Shield" },
          { kind: "presence", comp: "Shield", mark: "held)", alias: true },
        ],
        escapes: [{ kind: "slot-value", mark: "held);" }],
      },
    ],
  },
];

/** A spread hides how many storages it lists, so unlike an empty list it still gets a view. */
const SHAPELESS_CASES: readonly ListCase[] = [
  {
    name: "no view for an empty list",
    source: `each([], (e: any) => {
	visit(e.Velocity.length);
});`,
    want: [],
  },
  {
    name: "no view for an empty list with a filter",
    source: `each([], { all: [Shield] }, (e: any) => {
	visit(e.Velocity.length);
});`,
    want: [],
  },
  {
    name: "one view, classified against no shape, for a list holding a spread",
    source: `each([...[enemies, marked]], (e: any) => {
	visit(e.Velocity.length);
});`,
    want: [
      {
        uses: [
          { kind: "field-read", comp: "Velocity", field: "length", mark: "e.Velocity.length" },
        ],
        escapes: [],
      },
    ],
  },
];

const project = new CallbackProject(
  [],
  [...LIST_CASES, ...SHAPELESS_CASES].map(({ source }) => source),
);

beforeAll(() => project.open(), SPAWN_TIMEOUT_MS);

afterAll(() => project.close());

describe("callback summary, when the loop lists several storages", () => {
  it.each(LIST_CASES)(
    "reports the view uses and escapes of each storage for $name",
    async ({ source, want }) => {
      const located = await project.viewCall(source);

      const { callback, table } = await project.summarize(located);

      expect(viewsAt(table, callback.views)).toStrictEqual(wantedViews(located, want));
    },
  );
});

describe("callback analysis, when the listed storages resolve to no shape", () => {
  it.each(SHAPELESS_CASES)("reports $name", async ({ source, want }) => {
    const located = await project.viewCall(source);

    const { callback, table } = await project.analyzed(located);

    expect(viewsAt(table, callback.views)).toStrictEqual(wantedViews(located, want));
  });
});
