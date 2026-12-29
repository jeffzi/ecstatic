import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hazardPoints } from "../../../../src/plugin/optimizer/analysis/hazard.js";
import { SPAWN_TIMEOUT_MS } from "../project.js";
import {
  type HazardCase,
  type HazardFreeCase,
  HazardProject,
  markOffsets,
} from "./hazard-project.js";

const HAZARD_FREE_CASES: readonly HazardFreeCase[] = [
  {
    name: "data properties behind Readonly, Pick, and Object.freeze",
    source: `interface Extent {
	size: number;
}
class Slab {
	size = 1;
}
declare const locked: Readonly<Extent>;
declare const picked: Pick<Slab, "size">;
const still = Object.freeze({ size: 1 });
const spot = Object.freeze({ x: 1 });
const score = Object.freeze({ value: 1 });
each(enemies, (e) => {
	total = locked.size + picked.size + still.size;
	total = still["size"];
	picked.size = 2;
	const { size } = still;
	set(enemies, e.id, Position, spot);
	setResource(world, Score, score);
});`,
  },
  {
    name: "ops that read nothing from an argument typed any",
    source: `each(enemies, (e) => {
	total += has(enemies, loose, Shield) ? 1 : 0;
	total += alive(enemies, loose) ? 1 : 0;
	disable(enemies, loose, Shield);
	despawn(enemies, loose);
	total += getResource(world, loose) ? 1 : 0;
});`,
  },
  {
    name: "elements and lengths of arrays, tuples, typed arrays, and strings",
    source: `declare const fixed: readonly number[];
declare const pair: [number, number];
declare const sealed: readonly [first: number, second: number];
declare const text: string;
const floats = new Float32Array(4);
const bytes = new Uint8Array(4);
each(enemies, () => {
	total = visited[total]! + fixed[total]! + pair[total]! + sealed[total]!;
	total = floats[total]! + bytes[0]!;
	total = visited.length + pair.length + floats.length + text.length;
	total = pair[0] + sealed[1];
	const { 0: head, length } = pair;
	const letter = text[total];
	visited[total] = 1;
	pair[0] = 1;
	floats[total] = 1;
});`,
  },
  {
    name: "elements of an array reached through a type parameter",
    source: `function sweep<T extends number[]>(list: T): void {
	each(enemies, () => {
		const read = list[total];
	});
}`,
  },
  {
    name: "a data property of a type parameter's constraint",
    source: `function sweep<T extends { size: number }>(held: T): void {
	each(enemies, () => {
		total = held.size;
	});
}`,
  },
  {
    name: "enum members and the exports of a namespace",
    source: `enum Kind {
	Small = 1,
}
namespace Limits {
	export const most = 4;
}
each(enemies, () => {
	total = Kind.Small + Limits.most;
});`,
  },
  {
    name: "a value typed object kept by reference in a field",
    source: `declare const opaque: object;
const Held = component("Held", { value: ref<object>() });
const holders = register(createWorld(), archetype([Held]));
each(enemies, (e) => {
	set(holders, e.id, Held, { value: opaque });
});`,
  },
  {
    name: "empty object literals passed to ops",
    source: `each(enemies, (e) => {
	set(enemies, e.id, Position, {});
	spawn(ships, { Position: {} });
	setResource(world, Score, {});
});`,
  },
  {
    name: "functions, arrays, and typed arrays one level above the fields an op reads",
    source: `const Held = component("Held", {
	run: ref<() => number>(),
	list: ref<number[]>(),
	data: ref<Uint8Array>(),
});
const holders = register(createWorld(), archetype([Position], [Held]));
const bytes = new Uint8Array(4);
each(enemies, (e) => {
	enable(holders, e.id, Held, { run: () => 1, list: visited, data: bytes });
});`,
  },
  {
    name: "optional chains, whose receiver can be undefined",
    source: `declare const perhaps: { size: number } | undefined;
declare const letters: string | undefined;
each(enemies, () => {
	const size = perhaps?.size;
	const letter = letters?.[0];
});`,
  },
  {
    name: "characters of a string reached through a type parameter",
    source: `function sweep<T extends string>(text: T): void {
	each(enemies, () => {
		const letter = text[0];
	});
}`,
  },
  {
    name: "the data properties of an intersection",
    source: `declare const both: { x: number } & { y: number };
declare const key: "x" | "y";
function sweep<T extends { x: number }>(held: T & {}): void {
	each(enemies, (e) => {
		total = both.x + both.y + held.x;
		total = both[key];
		set(enemies, e.id, Position, both);
		set(enemies, e.id, Position, held);
	});
}`,
  },
  {
    name: "a property that a mapped type declares by a literal key",
    source: `declare const extent: Record<"size" | "count", number>;
declare const key: "size" | "count";
each(enemies, () => {
	total = extent.size + extent[key];
});`,
  },
];

const HAZARD_CASES: readonly HazardCase[] = [
  {
    name: "accessors behind Readonly, Pick, and Object.freeze",
    source: `declare const locked: Readonly<Box>;
declare const picked: Pick<Box, "size">;
const frozen = Object.freeze(box);
each(enemies, () => {
	total = locked.size;
	total = picked.size;
	picked.size = 2;
	total = frozen.size;
	total = frozen["size"];
	const { size } = frozen;
});`,
    marks: [
      "locked.size;",
      "picked.size;",
      "picked.size = 2",
      "frozen.size;",
      `frozen["size"]`,
      "size } = frozen",
    ],
  },
  {
    name: "accessor fields, behind Readonly or not",
    source: `class Dial {
	accessor level = 1;
}
const dial = new Dial();
declare const locked: Readonly<Dial>;
each(enemies, () => {
	total = dial.level;
	total = locked.level;
});`,
    marks: ["dial.level", "locked.level"],
  },
  {
    name: "a property that a mapped type leaves without a declaration",
    source: `type Renamed<T> = { [K in keyof T as K]: T[K] };
declare const renamed: Renamed<Box>;
each(enemies, () => {
	total = renamed.size;
});`,
    marks: ["renamed.size"],
  },
  {
    name: "an accessor in one member of a union",
    source: `declare const either: Readonly<Box> | { size: number };
each(enemies, () => {
	total = either.size;
});`,
    marks: ["either.size"],
  },
  {
    name: "ops that read a frozen object's getter",
    source: `const spot = Object.freeze({ get x(): number { return make(); } });
const score = Object.freeze({ get value(): number { return make(); } });
each(enemies, (e) => {
	set(enemies, e.id, Position, spot);
	spawn(ships, { Position: spot });
	setResource(world, Score, score);
});`,
    marks: ["set(enemies", "spawn(ships", "setResource(world"],
  },
  {
    name: "ops that convert a field typed any or unknown",
    source: `declare const mystery: { order: unknown };
each(enemies, (e) => {
	set(enemies, e.id, Position, { x: loose });
	spawn(ships, { Position: { x: loose } });
	enable(enemies, e.id, Shield, { hp: loose });
	// @ts-expect-error -- an unknown field converts as an any one does
	link(world, e.id, ChildOf, e.id, mystery);
});`,
    marks: ["set(enemies", "spawn(ships", "enable(enemies", "link(world"],
  },
  {
    name: "an op that converts the elements of an array typed any",
    source: `declare const ids: any[];
each(enemies, () => {
	enableMany(enemies, ids, { Stunned: true });
});`,
    marks: ["enableMany(enemies"],
  },
  {
    name: "setResource whose field takes the prefix a component reserves",
    source: `const Odd = resource("Odd", { __ecstatic_held: box });
each(enemies, () => {
	setResource(world, Odd, { __ecstatic_held: box });
});`,
    marks: ["setResource(world"],
  },
  {
    name: "setResource whose value holds a tuple",
    source: `declare const pair: [number, number];
each(enemies, () => {
	setResource(world, Score, { list: pair });
});`,
    marks: ["setResource(world"],
  },
  {
    name: "ops that read values whose type declares no property",
    source: `declare const opaque: object;
declare const empty: {};
declare const boxed: Object;
declare const bag: Record<string, number>;
each(enemies, (e) => {
	set(enemies, e.id, Position, opaque);
	enable(enemies, e.id, Shield, empty);
	link(world, e.id, ChildOf, e.id, boxed);
	spawn(ships, { Position: bag });
});`,
    marks: ["set(enemies", "enable(enemies", "link(world", "spawn(ships"],
  },
  {
    name: "ops that read a variable inferred from an empty literal, which can hold another object",
    source: `let spot = {};
spot = box;
const nest = { Position: {} };
nest.Position = box;
each(enemies, (e) => {
	set(enemies, e.id, Position, spot);
	spawn(ships, { Position: spot });
	spawn(ships, nest);
	setResource(world, Score, spot);
});`,
    marks: [
      "set(enemies",
      "spawn(ships, { Position: spot",
      "spawn(ships, nest",
      "setResource(world",
    ],
  },
  {
    name: "a property that only an `in` test gives the type",
    source: `declare const opaque: object;
declare const partly: { count: number };
if ("size" in opaque && "size" in partly) {
	each(enemies, (e) => {
		const first = opaque.size;
		const second = partly.size;
		const { size } = opaque;
	});
}`,
    marks: ["opaque.size", "partly.size", "size } = opaque"],
  },
  {
    name: "setResource whose value holds a type that declares no property",
    source: `declare const opaque: object;
declare const empty: {};
declare const boxed: Object;
declare const bag: Record<string, number>;
const Loot = resource("Loot", { a: opaque, b: empty, c: boxed, d: bag });
each(enemies, () => {
	setResource(world, Loot, { a: opaque });
	setResource(world, Loot, { b: empty });
	setResource(world, Loot, { c: boxed });
	setResource(world, Loot, { d: bag });
});`,
    marks: [
      "setResource(world, Loot, { a",
      "setResource(world, Loot, { b",
      "setResource(world, Loot, { c",
      "setResource(world, Loot, { d",
    ],
  },
  {
    name: "reads and writes that an index signature answers",
    source: `declare const bag: Record<string, number>;
declare const locked: Readonly<Record<string, number>>;
declare const either: { size: number } | Record<string, number>;
declare const partly: { size: number; [key: string]: number };
declare const key: string;
each(enemies, () => {
	total = bag[key]!;
	total = bag["size"]!;
	total = bag.size!;
	total = locked["size"]!;
	total = either["size"]!;
	total = partly[key]!;
	bag[key] = 1;
	bag["size"] = 1;
	const { size } = bag;
});`,
    marks: [
      "bag[key]!",
      `bag["size"]!`,
      "bag.size!",
      `locked["size"]`,
      `either["size"]`,
      "partly[key]",
      "bag[key] =",
      `bag["size"] =`,
      "size } = bag",
    ],
  },
  {
    name: "unknown keys of values whose type declares no property",
    source: `declare const opaque: object;
declare const empty: {};
declare const boxed: Object;
declare const key: string;
each(enemies, () => {
	// @ts-expect-error -- the read runs whatever the object holds under the key
	const first = opaque[key];
	// @ts-expect-error -- as above
	const second = empty[key];
	// @ts-expect-error -- as above
	const third = boxed[key];
});`,
    marks: ["opaque[key]", "empty[key]", "boxed[key]"],
  },
  {
    name: "a type parameter constrained to object",
    source: `function sweep<T extends object>(o: T, k: string & keyof T): void {
	each(enemies, (e) => {
		const read = o[k];
		set(enemies, e.id, Position, o);
	});
}`,
    marks: ["o[k]", "set(enemies"],
  },
  {
    name: "a type parameter without a constraint",
    source: `function sweep<T>(o: T, k: string & keyof T): void {
	each(enemies, () => {
		const read = o[k];
	});
}`,
    marks: ["o[k]"],
  },
  {
    name: "a named read through a type parameter constrained to an index signature",
    source: `function sweep<T extends Record<string, number>>(o: T): void {
	each(enemies, () => {
		const read = o["size"];
	});
}`,
    marks: [`o["size"]`],
  },
  {
    name: "an op that converts a field typed by a type parameter without a constraint",
    source: `function sweep<T>(value: T): void {
	each(enemies, (e) => {
		// @ts-expect-error -- the parameter can stand for an object, which the column converts
		set(enemies, e.id, Position, { x: value });
	});
}`,
    marks: ["set(enemies"],
  },
  {
    name: "elements of a local type named like a typed array",
    source: `interface Float32Array {
	[index: number]: number;
}
declare const fake: Float32Array;
each(enemies, () => {
	total = fake[total]!;
});`,
    marks: ["fake[total]"],
  },
  {
    name: "setResource whose value intersects a class instance",
    source: `declare const both: { at: number } & Stamp;
each(enemies, () => {
	setResource(world, Score, { stamp: both });
});`,
    marks: ["setResource(world"],
  },
  {
    name: "an accessor that a global augmentation gives a primitive",
    source: `declare global {
	interface Number {
		get half(): number;
	}
}
each(enemies, () => {
	total = total.half;
});`,
    marks: ["total.half"],
  },
];

let project: HazardProject;

beforeAll(async () => {
  project = await HazardProject.open(
    [...HAZARD_FREE_CASES, ...HAZARD_CASES].map(({ source }) => source),
  );
}, SPAWN_TIMEOUT_MS);

afterAll(() => project.close());

describe("hazardPoints, for what a property read can run", () => {
  it.each(HAZARD_FREE_CASES)("records no hazard point for $name", async ({ source }) => {
    const { scope, callback } = await project.callbackIn(source);

    const { points } = await hazardPoints(scope, callback);

    expect(points.map((node) => node.getText())).toStrictEqual([]);
  });

  it.each(HAZARD_CASES)("records each read for $name", async ({ source, marks }) => {
    const { scope, callback } = await project.callbackIn(source);

    const { points } = await hazardPoints(scope, callback);

    expect(points.map((node) => node.getStart())).toStrictEqual(markOffsets(source, marks));
  });
});
