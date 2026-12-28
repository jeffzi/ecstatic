import { describe, expect, it } from "vitest";

import {
  archetype,
  component,
  createWorld,
  register,
  relation,
} from "../../../src/ecstatic/index.js";
import { assertShape } from "../../../src/ecstatic/shape-guard.js";
import {
  addDeclarationFile,
  type ArchShape,
  type Component,
  componentField,
  type Field,
  opByName,
  shapeComponent,
  shapeKey,
  type Site,
} from "../../../src/plugin/optimizer/facts.js";

/** A call site of `each` with nothing recorded on it. */
function emptySite(): Site {
  return {
    callback: undefined,
    reasons: [],
    nested: [],
    shapes: [],
    declarationFiles: [],
    root: "",
    pos: { file: "main.ts", offset: 0, line: 1, column: 1 },
    call: 0,
    op: "each",
    context: "expression-statement",
    arrayLiteral: false,
  };
}

/** A non-relation component with no fields. */
function tag(name: string): Component {
  return { name, fields: [], relation: false };
}

/** A field named `name` of the number kind. */
function numberField(name: string): Field {
  return { name, kind: "number" };
}

/** A component named `name` holding number fields named `fields`. */
function numbers(name: string, ...fields: string[]): Component {
  return { name, fields: fields.map(numberField), relation: false };
}

/** A shape whose required components are `comps` and that has no optionals. */
function requiredOnly(...comps: Component[]): ArchShape {
  return { required: comps, optional: [] };
}

describe("opByName", () => {
  it("finds an op by its name", () => {
    const op = opByName("each");

    expect(op).toBe("each");
  });

  it("finds nothing for a name whose case differs from an op's", () => {
    const op = opByName("Each");

    expect(op).toBeUndefined();
  });
});

/** `class Ship extends Archetype([Position], [Shield, Stunned, Boost])`. */
const SHIP_SHAPE: ArchShape = {
  required: [numbers("Position", "x", "y")],
  optional: [numbers("Shield", "hp"), tag("Stunned"), tag("Boost")],
};

describe("shapeKey", () => {
  const Position = component("Position", { x: 0, y: 0 });
  const Shield = component("Shield", { hp: 0 });
  const Stunned = component("Stunned");
  const Boost = component("Boost");
  const Body = component("Body", { z: false, a: "", m: 0 });
  const ChildOf = relation("ChildOf", { order: 0 });
  const Rocket = component("Rocket\u{1F680}");

  const cases = [
    {
      name: "required then optional, each name length-prefixed",
      shape: SHIP_SHAPE,
      arch: archetype([Position], [Shield, Stunned, Boost]),
    },
    {
      name: "fields sorted by name with their column kinds",
      shape: requiredOnly({
        name: "Body",
        fields: [
          { name: "z", kind: "boolean" },
          { name: "a", kind: "plain" },
          { name: "m", kind: "number" },
        ],
        relation: false,
      }),
      arch: archetype([Body]),
    },
    {
      name: "relation flag",
      shape: requiredOnly({ ...numbers("ChildOf", "order"), relation: true }),
      arch: archetype([ChildOf]),
    },
    {
      name: "astral-plane name length counts a surrogate pair as two",
      shape: requiredOnly(tag("Rocket\u{1F680}")),
      arch: archetype([Rocket]),
    },
  ];

  it("sorts field names by UTF-16 code unit, astral before high BMP", () => {
    const shape = requiredOnly(numbers("Glyph", "Ａ", "\u{1D400}"));

    const got = shapeKey(shape);

    expect(got).toBe("c5:Glyph{2:\u{1D400}=n,1:Ａ=n}|");
  });

  it.each(cases)("matches the runtime shape guard for $name", ({ shape, arch }) => {
    const storage = register(createWorld(), arch);

    const key = shapeKey(shape);

    expect(() => {
      assertShape(storage, key);
    }).not.toThrow();
  });

  it("leaves unsorted fields in declaration order", () => {
    const shape = requiredOnly(numbers("Body", "z", "a"));

    shapeKey(shape);

    expect(shape.required[0]?.fields).toStrictEqual([numberField("z"), numberField("a")]);
  });
});

describe("shapeComponent", () => {
  const pos = numbers("Pos", "x");
  const frozen = tag("Frozen");
  const shape: ArchShape = { required: [pos], optional: [frozen] };

  it.each([
    { name: "a required component", lookup: "Pos", want: pos },
    { name: "an optional component", lookup: "Frozen", want: frozen },
    { name: "an absent component", lookup: "Vel", want: undefined },
  ])("finds $name", ({ lookup, want }) => {
    const got = shapeComponent(shape, lookup);

    expect(got).toStrictEqual(want);
  });
});

describe("componentField", () => {
  const comp: Component = {
    name: "Pos",
    fields: [numberField("x"), { name: "on", kind: "boolean" }],
    relation: false,
  };

  it.each([
    { name: "a declared field", lookup: "on", want: { name: "on", kind: "boolean" } },
    { name: "an absent field", lookup: "y", want: undefined },
  ])("finds $name", ({ lookup, want }) => {
    const got = componentField(comp, lookup);

    expect(got).toStrictEqual(want);
  });
});

describe("addDeclarationFile", () => {
  it.each([
    {
      name: "keeps files added out of order sorted",
      files: ["/p/c.ts", "/p/a.ts", "/p/b.ts"],
      want: ["/p/a.ts", "/p/b.ts", "/p/c.ts"],
    },
    {
      name: "records a file added twice once",
      files: ["/p/b.ts", "/p/a.ts", "/p/b.ts"],
      want: ["/p/a.ts", "/p/b.ts"],
    },
  ])("$name", ({ files, want }) => {
    const site = emptySite();

    for (const file of files) {
      addDeclarationFile(site, file);
    }

    expect(site.declarationFiles).toStrictEqual(want);
  });
});
