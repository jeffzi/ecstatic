import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EscapeKind } from "../../../../src/plugin/optimizer/facts.js";
import { SPAWN_TIMEOUT_MS } from "../project.js";
import {
  CallbackProject,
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

/** A source whose loop lists several storages, with the view facts of each in list order. */
interface ListCase {
  readonly name: string;
  readonly source: string;
  readonly want: readonly WantView[];
}

/** `uses` in a storage that lacks every component they name. */
function absent(uses: readonly WantUse[]): WantUse[] {
  return uses.map((use) => (use.comp === undefined ? use : { ...use, absent: true }));
}

const SHARED_VIEW: WantView = {
  uses: [
    { kind: "field-assign", comp: "Position", field: "x", mark: "e.Position.x" },
    { kind: "id", mark: "e.id;" },
    { kind: "tag", comp: "Stunned", mark: "e.Stunned" },
  ],
  escapes: [
    { kind: "view", mark: "e);" },
    { kind: "nested", mark: "e.id)" },
  ],
};

const VELOCITY_USES: readonly WantUse[] = [
  { kind: "field-read", comp: "Velocity", field: "dx", mark: "e.Velocity.dx" },
  { kind: "presence", comp: "Velocity", mark: "e.Velocity)" },
  { kind: "optional-read", comp: "Velocity", field: "dy", mark: "e.Velocity?.dy" },
  { kind: "compare", comp: "Velocity", mark: "e.Velocity === undefined", slotOperand: "left" },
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

const MISSING_KEYS_VIEW: WantView = {
  uses: [],
  escapes: [
    { kind: "key", mark: "e.Boost" },
    { kind: "key", mark: "e.Velocity.length" },
  ],
};

const LIST_CASES: readonly ListCase[] = [
  {
    name: "components every storage holds, required in one and optional in another",
    source: `each([enemies, marked], (e) => {
	e.Position.x = e.id;
	visit(e.Stunned);
	visit(e);
	visit(() => e.id);
});`,
    want: [SHARED_VIEW, SHARED_VIEW],
  },
  {
    name: "a data component one storage lacks",
    source: `each([enemies, marked], (e: any) => {
	visit(e.Velocity.dx);
	if (e.Velocity) xs.push(1);
	visit(e.Velocity?.dy);
	visit(e.Velocity === undefined);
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
      {
        uses: [{ kind: "tag", comp: "Stunned", mark: "e.Stunned", absent: true }],
        escapes: [],
      },
      { uses: [{ kind: "tag", comp: "Stunned", mark: "e.Stunned" }], escapes: [] },
    ],
  },
  {
    name: "a data component one storage lacks, in a form that lowers in no storage",
    source: `each([enemies, marked], (e: any) => {
	visit(e.Velocity);
});`,
    want: [
      { uses: [], escapes: [{ kind: "slot-value", mark: "e.Velocity" }] },
      { uses: [], escapes: [{ kind: "slot-value", mark: "e.Velocity" }] },
    ],
  },
  {
    name: "a component and a field no storage holds",
    source: `each([enemies, marked], (e: any) => {
	visit(e.Boost);
	visit(e.Velocity.length);
});`,
    want: [MISSING_KEYS_VIEW, MISSING_KEYS_VIEW],
  },
  {
    name: "a field one storage's component of the name lacks",
    source: `${SHIELD_STORAGES}each([counted, enemies, marked], (e: any) => {
	visit(e.Shield.label);
});`,
    want: [
      { uses: [], escapes: [{ kind: "key", mark: "e.Shield.label" }] },
      {
        uses: [{ kind: "field-read", comp: "Shield", field: "label", mark: "e.Shield.label" }],
        escapes: [],
      },
      {
        uses: [
          {
            kind: "field-read",
            comp: "Shield",
            field: "label",
            mark: "e.Shield.label",
            absent: true,
          },
        ],
        escapes: [],
      },
    ],
  },
  {
    name: "arithmetic on a field that is boolean in one storage alone",
    source: `${SHIELD_STORAGES}each([enemies, counted, marked], (e: any) => {
	e.Shield.active += 1;
});`,
    want: [
      { uses: [], escapes: [{ kind: "boolean-arithmetic", mark: "e.Shield.active" }] },
      {
        uses: [{ kind: "field-assign", comp: "Shield", field: "active", mark: "e.Shield.active" }],
        escapes: [],
      },
      {
        uses: [
          {
            kind: "field-assign",
            comp: "Shield",
            field: "active",
            mark: "e.Shield.active",
            absent: true,
          },
        ],
        escapes: [],
      },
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

const project = new CallbackProject(
  [],
  LIST_CASES.map(({ source }) => source),
);

beforeAll(() => project.open(), SPAWN_TIMEOUT_MS);

afterAll(() => project.close());

describe("callback summary, when the loop lists several storages", () => {
  it.each(LIST_CASES)(
    "reports the view uses and escapes of each storage for $name",
    async ({ source, want }) => {
      const located = await project.viewCall(source);

      const { callback, table } = await project.summarize(located);

      expect(
        callback.views.map(({ uses, escapes }) => ({
          uses: uses.map((use) => useAt(table, use)),
          escapes: escapes.map(({ kind, node }) => ({ kind, offset: nodeOffset(table, node) })),
        })),
      ).toStrictEqual(
        want.map(({ uses, escapes }) => ({
          uses: uses.map((use) => wantedUse(located, use)),
          escapes: escapes.map(({ kind, mark }) => ({ kind, offset: markOffset(located, mark) })),
        })),
      );
    },
  );
});
