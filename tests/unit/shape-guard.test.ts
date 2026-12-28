import { assert, describe, expect, it } from "vitest";

import { type ArchetypeDescriptor, archetype } from "../../src/ecstatic/archetype.js";
import { component } from "../../src/ecstatic/component.js";
import { createWorld, register, type Storage } from "../../src/ecstatic/index.js";
import { relation } from "../../src/ecstatic/relation.js";
import {
  assertComponentShape,
  assertFilterMember,
  assertShape,
  isStorageComponent,
} from "../../src/ecstatic/shape-guard.js";
import { asMutableDescriptor } from "./fixtures.js";

const Position = component("Position", { x: 0, y: 0 });
const Shield = component("Shield", { hp: 0 });
const Stunned = component("Stunned");
const Boost = component("Boost");
const Body = component("Body", { z: false, a: "", m: 0 });
const Mixed = component("Mixed", { b: 0, Z: false, _q: "" });
const ChildOf = relation("ChildOf", { order: 0 });
const Rocket = component("Rocket\u{1F680}");
// A different descriptor that shares Shield's name.
const ShieldCopy = component("ShieldCopy", { hp: 0 });
asMutableDescriptor(ShieldCopy).__ecstatic_name = "Shield";
// A descriptor that shares Shield's name but not its field kinds.
const TextShield = component("TextShield", { hp: "" });
asMutableDescriptor(TextShield).__ecstatic_name = "Shield";

/** Registers `arch` in a fresh world and returns its storage. */
function storageOf(arch: ArchetypeDescriptor): Storage {
  return register(createWorld(), arch);
}

/** Runs `act` and returns the error it throws, failing the test when it returns normally. */
function errorFrom(act: () => void): Error {
  try {
    act();
  } catch (error) {
    assert(error instanceof Error, "expected an Error instance");
    return error;
  }
  throw new Error("expected the call to throw");
}

describe("assertShape", () => {
  describe("when the key matches the storage's shape", () => {
    it.each([
      {
        name: "required then optional, each name length-prefixed",
        arch: archetype([Position], [Shield, Stunned, Boost]),
        key: "c8:Position{1:x=n,1:y=n}|c6:Shield{2:hp=n}c7:Stunned{}c5:Boost{}",
      },
      {
        name: "fields sorted by name with their column kinds",
        arch: archetype([Body]),
        key: "c4:Body{1:a=p,1:m=n,1:z=b}|",
      },
      {
        name: "mixed-case names in code-unit order",
        arch: archetype([Mixed]),
        key: "c5:Mixed{1:Z=b,2:_q=p,1:b=n}|",
      },
      {
        name: "relation flag with data fields and no target",
        arch: archetype([ChildOf]),
        key: "r7:ChildOf{5:order=n}|",
      },
      {
        name: "astral-plane name length counts a surrogate pair as two",
        arch: archetype([Rocket]),
        key: "c8:Rocket\u{1F680}{}|",
      },
    ])("returns for $name", ({ arch, key }) => {
      const storage = storageOf(arch);

      expect(() => {
        assertShape(storage, key);
      }).not.toThrow();
    });
  });

  describe("when the key differs from the storage's shape", () => {
    it("throws naming both shapes", () => {
      const storage = storageOf(archetype([Body]));

      const error = errorFrom(() => {
        assertShape(storage, "c4:Body{1:a=p,1:m=n}|");
      });

      expect(error.message).toBe(
        "ecstatic: shape guard expected c4:Body{1:a=p,1:m=n}|, got c4:Body{1:a=p,1:m=n,1:z=b}|",
      );
    });

    it("throws on a repeated call to a storage that matched before", () => {
      const storage = storageOf(archetype([Position]));
      assertShape(storage, "c8:Position{1:x=n,1:y=n}|");

      const error = errorFrom(() => {
        assertShape(storage, "c8:Position{1:x=n}|");
      });

      expect(error.message).toBe(
        "ecstatic: shape guard expected c8:Position{1:x=n}|, got c8:Position{1:x=n,1:y=n}|",
      );
    });
  });

  describe("when another storage matched the key before", () => {
    it("throws naming the differing storage's shape", () => {
      const key = "c8:Position{1:x=n,1:y=n}|";
      assertShape(storageOf(archetype([Position])), key);
      const other = storageOf(archetype([Shield]));

      const error = errorFrom(() => {
        assertShape(other, key);
      });

      expect(error.message).toBe(`ecstatic: shape guard expected ${key}, got c6:Shield{2:hp=n}|`);
    });
  });

  describe("when the key matches a storage that failed before", () => {
    it("returns", () => {
      const storage = storageOf(archetype([Shield]));
      errorFrom(() => {
        assertShape(storage, "c6:Shield{}|");
      });

      expect(() => {
        assertShape(storage, "c6:Shield{2:hp=n}|");
      }).not.toThrow();
    });
  });

  describe("when the value has no archetype", () => {
    it.each([
      { name: "a number", value: 42 },
      { name: "null", value: null },
      { name: "an object whose archetype is no archetype", value: { archetype: 1 } },
      {
        name: "an object whose archetype lacks the component lookup",
        value: { archetype: { components: [Position], optionals: [] } },
      },
    ])("throws naming the expected shape and the missing archetype for $name", ({ value }) => {
      const error = errorFrom(() => {
        assertShape(value, "c1:A{}|");
      });

      expect(error.message).toBe(
        "ecstatic: shape guard expected c1:A{}|, got a value with no archetype",
      );
    });
  });
});

describe("assertComponentShape", () => {
  describe("when the storage's component agrees with the key", () => {
    it("returns", () => {
      const storage = storageOf(archetype([Position, Shield]));

      expect(() => {
        assertComponentShape(storage, "Shield", "c6:Shield{2:hp=n}");
      }).not.toThrow();
    });
  });

  describe("when the storage does not hold the component", () => {
    it("returns", () => {
      const storage = storageOf(archetype([Position], [Boost]));

      expect(() => {
        assertComponentShape(storage, "Shield", "c6:Shield{2:hp=n}");
      }).not.toThrow();
    });
  });

  describe("when the storage's component differs from the key", () => {
    it("throws naming both shapes for an optional component", () => {
      const storage = storageOf(archetype([Position], [Shield]));

      const error = errorFrom(() => {
        assertComponentShape(storage, "Shield", "c6:Shield{2:hp=p}");
      });

      expect(error.message).toContain("expected c6:Shield{2:hp=p}");
      expect(error.message).toContain("got c6:Shield{2:hp=n}");
    });
  });

  describe("when the same component matched another key before", () => {
    it("throws naming both shapes", () => {
      const storage = storageOf(archetype([Shield]));
      assertComponentShape(storage, "Shield", "c6:Shield{2:hp=n}");

      const error = errorFrom(() => {
        assertComponentShape(storage, "Shield", "c6:Shield{}");
      });

      expect(error.message).toContain("expected c6:Shield{}");
      expect(error.message).toContain("got c6:Shield{2:hp=n}");
    });
  });

  describe("when a same-named component of another storage matched the key before", () => {
    it("throws naming the differing component's shape", () => {
      const key = "c6:Shield{2:hp=n}";
      assertComponentShape(storageOf(archetype([Shield])), "Shield", key);
      const other = storageOf(archetype([TextShield]));

      const error = errorFrom(() => {
        assertComponentShape(other, "Shield", key);
      });

      expect(error.message).toContain("{2:hp=p}");
    });
  });
});

describe("assertFilterMember", () => {
  describe("when the archetype agrees with the build", () => {
    it.each([
      { name: "a held component expected present", expectPresent: true, descriptor: Shield },
      { name: "a missing component expected absent", expectPresent: false, descriptor: Boost },
    ])("returns for $name", ({ expectPresent, descriptor }) => {
      const storage = storageOf(archetype([Position, Shield]));

      expect(() => {
        assertFilterMember(storage, descriptor, expectPresent);
      }).not.toThrow();
    });
  });

  describe("when the archetype disagrees with the build", () => {
    it.each([
      {
        name: "a missing component expected present",
        expectPresent: true,
        descriptor: Boost,
        componentName: "Boost",
        expected: "present",
        other: "absent",
      },
      {
        name: "a held component expected absent",
        expectPresent: false,
        descriptor: Shield,
        componentName: "Shield",
        expected: "absent",
        other: "present",
      },
    ])(
      "throws naming the component and the expectation for $name",
      ({ expectPresent, descriptor, componentName, expected, other }) => {
        const storage = storageOf(archetype([Position, Shield]));

        const error = errorFrom(() => {
          assertFilterMember(storage, descriptor, expectPresent);
        });

        expect(error.message).toContain(componentName);
        expect(error.message).toContain(expected);
        expect(error.message).not.toContain(other);
      },
    );
  });

  describe("when the archetype holds a different descriptor of the same name", () => {
    it("throws for the descriptor expected present", () => {
      const storage = storageOf(archetype([Shield]));

      const error = errorFrom(() => {
        assertFilterMember(storage, ShieldCopy, true);
      });

      expect(error.message).toContain("Shield");
    });
  });

  describe("when the value has no archetype", () => {
    it.each([
      { name: "null", value: null, expectPresent: true },
      { name: "undefined", value: undefined, expectPresent: false },
      {
        name: "an object whose archetype is no archetype",
        value: { archetype: 1 },
        expectPresent: true,
      },
    ])(
      "throws naming the component and the missing archetype for $name",
      ({ value, expectPresent }) => {
        const error = errorFrom(() => {
          assertFilterMember(value, Shield, expectPresent);
        });

        expect(error.message).toContain("Shield");
        expect(error.message).toContain("no archetype");
      },
    );
  });
});

describe("isStorageComponent", () => {
  it.each([
    { label: "a required component", name: "Position", descriptor: Position, expected: true },
    {
      label: "a same-named descriptor of another package copy",
      name: "Shield",
      descriptor: ShieldCopy,
      expected: false,
    },
    {
      label: "another component the storage holds",
      name: "Shield",
      descriptor: Position,
      expected: false,
    },
  ])("returns $expected for $label", ({ name, descriptor, expected }) => {
    const storage = storageOf(archetype([Position], [Shield]));

    expect(isStorageComponent(storage, name, descriptor)).toBe(expected);
  });
});
