import { describe, expect, it } from "vitest";

import { component, components } from "../../src/ecstatic/component.js";
import { asMutableDescriptor } from "./fixtures.js";

describe("components", () => {
  it("returns descriptors keyed by component name", () => {
    const defs = components({
      ComponentsSpecPosition: { x: 0, y: 0 },
      ComponentsSpecVelocity: { vx: 0, vy: 0 },
    });

    expect(asMutableDescriptor(defs.ComponentsSpecPosition).__ecstatic_name).toBe(
      "ComponentsSpecPosition",
    );
    expect(asMutableDescriptor(defs.ComponentsSpecVelocity).__ecstatic_defaults["vx"]).toBe(0);
  });

  it("uses omitted fields as a tag descriptor", () => {
    const Stunned = component("ComponentsSpecSingleStunned");

    expect(asMutableDescriptor(Stunned).__ecstatic_name).toBe("ComponentsSpecSingleStunned");
    expect(asMutableDescriptor(Stunned).__ecstatic_fields.length).toBe(0);
  });

  it("rejects invalid single-component field defaults without reserving the name", () => {
    expect(() => {
      // @ts-expect-error the types reject a number; JavaScript callers can still pass one
      component("ComponentsSpecInvalidSingle", 0);
    }).toThrow("ComponentsSpecInvalidSingle");

    const Position = component("ComponentsSpecInvalidSingle", { x: 0, y: 0 });
    expect(asMutableDescriptor(Position).__ecstatic_name).toBe("ComponentsSpecInvalidSingle");
    expect(asMutableDescriptor(Position).__ecstatic_fields.length).toBe(2);
  });

  it("rejects mixed batched component field defaults without partially reserving names", () => {
    const validName = "ComponentsSpecAtomicBatchValid";
    const invalidName = "ComponentsSpecAtomicBatchInvalid";

    expect(() => {
      components({
        [validName]: { x: 0, y: 0 },
        // @ts-expect-error the types reject a boolean; JavaScript callers can still pass one
        [invalidName]: false,
      });
    }).toThrow(invalidName);

    const valid = component(validName, { z: 0 });
    expect(asMutableDescriptor(valid).__ecstatic_name).toBe(validName);

    const invalid = component(invalidName, { vx: 0, vy: 0 });
    expect(asMutableDescriptor(invalid).__ecstatic_name).toBe(invalidName);
  });

  it("re-declaring equal-shape names alongside new names returns existing and new descriptors", () => {
    const first = component("ComponentsSpecIdempotent_Existing", { x: 0 });
    const defs = components({
      ComponentsSpecIdempotent_Existing: { x: 0 },
      ComponentsSpecIdempotent_New: { y: 0 },
    });

    expect(defs.ComponentsSpecIdempotent_Existing).toBe(first);
    expect(asMutableDescriptor(defs.ComponentsSpecIdempotent_New).__ecstatic_name).toBe(
      "ComponentsSpecIdempotent_New",
    );
  });

  it("rejects entire batch when any name has a shape conflict", () => {
    component("ComponentsSpecAtomicConflict_Old", { x: 0 });
    const newName = "ComponentsSpecAtomicConflict_New";

    expect(() => {
      components({
        [newName]: { z: 0 },
        ComponentsSpecAtomicConflict_Old: { y: 0 },
      });
    }).toThrow("ComponentsSpecAtomicConflict_Old");

    expect(() => {
      component(newName, { w: 0 });
    }).not.toThrow();
  });
});
