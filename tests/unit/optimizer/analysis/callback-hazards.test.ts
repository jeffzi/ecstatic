import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SPAWN_TIMEOUT_MS } from "../project.js";
import { CallbackProject, markOffset, nodeOffset, REGISTER_DECL } from "./callback-project.js";

/** A module whose loop callback holds a hazard point at the first occurrence of each mark. */
interface HazardCase {
  readonly name: string;
  readonly source: string;
  readonly marks: readonly string[];
}

const LOOSE_CASES: readonly HazardCase[] = [
  {
    name: "the body, past view uses on an any-typed view",
    source: `${REGISTER_DECL}each(s, (e: any) => {
	e.Position.x = 1;
	register(e.id);
});`,
    marks: ["register(e.id)"],
  },
  {
    name: "the parameter defaults",
    source: `declare function make(): number;
each(s, ({ Position: { x = make() } }: any) => {});`,
    marks: ["Position: {", "x = make", "make() }"],
  },
];

/** Declares the values {@link ASSIGNING_CALLBACK} assigns. */
const ASSIGNED_DECL = `declare const loose: any;
declare const plain: { size: number };
declare const samples: Float64Array;
declare const outer: { x: number; name: string; either: number | string };
let total = 0;
`;

/** A callback that assigns targets of every kind, shared by an `each` and a `query`. */
const ASSIGNING_CALLBACK = `(e) => {
	const held = e.Position;
	e.Position.x = loose;
	e.Position.x ||= loose;
	e.Position.y &&= loose;
	held.x = loose;
	e.Position.x! = loose;
	e.Position.x = plain as unknown as number;
	e.Position.y ??= loose;
	e.Position.y = total;
	total = loose;
	samples[0] = loose;
	outer.x = loose;
	outer.name = loose;
	outer.either = loose;
	if (e.Shield) {
		e.Shield.hp = loose;
		e.Shield.active = loose;
		e.Shield.label = loose;
		e.Shield.owner = loose;
	}
}`;

/** The assignments in {@link ASSIGNING_CALLBACK} that can convert an object to a number. */
const CONVERTING_MARKS: readonly string[] = [
  "e.Position.x = loose",
  "e.Position.x ||=",
  "e.Position.y &&=",
  "held.x =",
  "e.Position.x! =",
  "e.Position.x = plain",
  "e.Position.y ??=",
  "samples[0] =",
  "outer.x =",
  "outer.either =",
  "e.Shield.hp =",
  "e.Shield.owner =",
];

const ASSIGNING_CASES: readonly HazardCase[] = [
  {
    name: "an each",
    source: `${ASSIGNED_DECL}each(enemies, ${ASSIGNING_CALLBACK});`,
    marks: CONVERTING_MARKS,
  },
  {
    name: "a query",
    source: `import { query } from "../../src/ecstatic/index.js";
${ASSIGNED_DECL}query(createWorld(), { all: [Position], any: [Shield] }, ${ASSIGNING_CALLBACK});`,
    marks: CONVERTING_MARKS,
  },
];

const OPEN_TARGET_SOURCE = `export function store<T>(box: { value: T }, loose: any): void {
	each(s, () => {
		box.value = loose;
	});
}`;

const project = new CallbackProject(
  [...LOOSE_CASES.map(({ source }) => source), OPEN_TARGET_SOURCE],
  ASSIGNING_CASES.map(({ source }) => source),
);

beforeAll(() => project.open(), SPAWN_TIMEOUT_MS);

afterAll(() => project.close());

describe("callback hazards", () => {
  it.each(LOOSE_CASES)("records the hazard points of $name", async ({ source, marks }) => {
    const located = await project.looseCall(source);

    const { callback, table } = await project.summarize(located);

    expect(callback.hazards.map((id) => nodeOffset(table, id))).toStrictEqual(
      marks.map((mark) => markOffset(located, mark)),
    );
  });

  it("records an any stored in a target typed by an open type parameter", async () => {
    const located = await project.looseCall(OPEN_TARGET_SOURCE);

    const { callback, table } = await project.summarize(located);

    expect(callback.hazards.map((id) => nodeOffset(table, id))).toStrictEqual([
      markOffset(located, "box.value ="),
    ]);
  });

  it.each(ASSIGNING_CASES)(
    "records each assignment that can convert an object to a number in $name",
    async ({ source, marks }) => {
      const located = await project.viewCall(source);

      const { callback, table } = await project.analyzed(located);

      expect(callback.hazards.map((id) => nodeOffset(table, id))).toStrictEqual(
        marks.map((mark) => markOffset(located, mark)),
      );
    },
  );
});
