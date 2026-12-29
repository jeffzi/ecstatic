import { describe, expect, it } from "vitest";

import {
  component,
  components,
  f32,
  f64,
  i8,
  i16,
  i32,
  isComponentDescriptor,
  isFieldDescriptor,
  ref,
  u8,
  u16,
  u32,
} from "../../src/ecstatic/component.js";
import { asMutableDescriptor } from "./fixtures.js";

describe("component", () => {
  it("stores sorted fields and defaults on the descriptor", () => {
    const { ComponentSpecSprite: Sprite } = components({
      ComponentSpecSprite: { image: "", frame: 0, flip: false },
    });

    expect(asMutableDescriptor(Sprite).__ecstatic_fields[0]).toBe("flip");
    expect(asMutableDescriptor(Sprite).__ecstatic_fields[1]).toBe("frame");
    expect(asMutableDescriptor(Sprite).__ecstatic_fields[2]).toBe("image");
    expect(asMutableDescriptor(Sprite).__ecstatic_defaults["image"]).toBe("");
    expect(asMutableDescriptor(Sprite).__ecstatic_defaults["frame"]).toBe(0);
    expect(asMutableDescriptor(Sprite).__ecstatic_defaults["flip"]).toBe(false);
  });

  it("sorts fields by byte order (uppercase before lowercase)", () => {
    const { ComponentSpecByteOrder: ByteOrder } = components({
      ComponentSpecByteOrder: { Zap: 0, alpha: 0, Beta: 0 },
    });

    // ASCII: B=66, Z=90, a=97
    // Byte order: Beta(66) < Zap(90) < alpha(97)
    expect(asMutableDescriptor(ByteOrder).__ecstatic_fields[0]).toBe("Beta");
    expect(asMutableDescriptor(ByteOrder).__ecstatic_fields[1]).toBe("Zap");
    expect(asMutableDescriptor(ByteOrder).__ecstatic_fields[2]).toBe("alpha");
  });

  describe("field name validation", () => {
    it.each([
      { flaw: "starts with a digit", field: "1field" },
      { flaw: "contains a hyphen", field: "field-name" },
      { flaw: "contains a non-ASCII character", field: "café" },
    ])("rejects a field name that $flaw", ({ field }) => {
      expect(() => {
        component("ComponentSpecInvalidField", { [field]: 0 });
      }).toThrow(`ComponentSpecInvalidField.${field}`);
    });

    it.each([
      { field: "__proto__", name: "ComponentSpecReserved_proto" },
      { field: "__ecstatic_custom", name: "ComponentSpecReserved_prefix" },
      { field: "constructor", name: "ComponentSpecReserved_inherited" },
    ])("rejects the reserved field name $field", ({ field, name }) => {
      expect(() => {
        component(name, { [field]: 0 });
      }).toThrow(new RegExp(`'${field}'.*${name}`));
    });

    it("leaves the component name free after rejecting a field name", () => {
      expect(() => {
        component("ComponentSpecRejected_single", { constructor: 0 });
      }).toThrow("constructor");

      expect(() => component("ComponentSpecRejected_single", { x: 0 })).not.toThrow();
    });

    it("registers no entry of a components() call that has a rejected field name", () => {
      expect(() => {
        components({
          ComponentSpecRejected_sibling: { x: 0 },
          ComponentSpecRejected_batch: { constructor: 0 },
        });
      }).toThrow(/'constructor'.*ComponentSpecRejected_batch/);

      expect(() => {
        components({
          ComponentSpecRejected_sibling: { y: 0 },
          ComponentSpecRejected_batch: { y: 0 },
        });
      }).not.toThrow();
    });

    it.each([
      { field: "isRelation", name: "ComponentSpecAllowed_isRelation" },
      { field: "constraints", name: "ComponentSpecAllowed_constraints" },
    ])("accepts $field, which only relations reserve", ({ field, name }) => {
      const Comp = component(name, { [field]: 0 });

      expect(asMutableDescriptor(Comp).__ecstatic_fields).toStrictEqual([field]);
    });

    it("accepts valid field names (letter/underscore start, alphanumeric and underscores)", () => {
      expect(() => {
        components({
          ComponentSpecValidation_underscore: { _field: 0 },
          ComponentSpecValidation_mixed: { Field1_name: 0 },
        });
      }).not.toThrow();
    });
  });

  it.each([
    { kind: "Date", fields: new Date() },
    { kind: "Map", fields: new Map() },
    { kind: "Set", fields: new Set() },
  ])("rejects a $kind as the fields argument", ({ kind, fields }) => {
    const name = `ComponentSpecFields_${kind}`;

    expect(() => {
      // @ts-expect-error the types reject a built-in object; JavaScript callers can still pass one
      component(name, fields);
    }).toThrow(name);
  });

  describe("ref", () => {
    it.each([
      { label: "object", name: "ComponentSpecRefRejectObject", data: { a: 1 } },
      { label: "array", name: "ComponentSpecRefRejectArray", data: [1] },
    ])("errors on $label default that is not ref()", ({ name, data }) => {
      expect(() => {
        // @ts-expect-error object and array defaults are rejected at the type level too
        component(name, { data });
      }).toThrow(/object defaults are not supported/);
    });

    it("stores undefined as default value for ref field", () => {
      const { ComponentSpecRefDefault: RefComp } = components({
        ComponentSpecRefDefault: { r: ref() },
      });

      expect(asMutableDescriptor(RefComp).__ecstatic_default_values[0]).toBeUndefined();
    });

    it("mixed ref and scalar fields have correct is_reference markers", () => {
      const { ComponentSpecMixed: MixedComp } = components({
        ComponentSpecMixed: { health: 100, target: ref(), cooldown: 0 },
      });

      // fields are sorted, so order is: cooldown, health, target
      expect(asMutableDescriptor(MixedComp).__ecstatic_is_reference[0]).toBe(false); // cooldown
      expect(asMutableDescriptor(MixedComp).__ecstatic_is_reference[1]).toBe(false); // health
      expect(asMutableDescriptor(MixedComp).__ecstatic_is_reference[2]).toBe(true); // target
    });
  });

  describe("idempotent registration", () => {
    it.each([
      { label: "fields", name: "IdempotentSpec_Fields", shape: { x: 0, y: 0 } },
      {
        label: "NaN defaults",
        name: "IdempotentSpec_NaN",
        shape: { x: Number.NaN, y: f32(Number.NaN) },
      },
    ])(
      "returns the identical descriptor for $label re-declared with equal shape",
      ({ name, shape }) => {
        const first = component(name, shape);
        const second = component(name, shape);

        expect(second).toBe(first);
      },
    );

    it.each([
      {
        label: "default values differ",
        name: "IdempotentSpec_DefaultConflict",
        first: { x: 0 },
        second: { x: 1 },
      },
      {
        label: "width markers differ",
        name: "IdempotentSpec_WidthMismatch",
        first: { x: f32(1) },
        second: { x: f64(1) },
      },
    ])("throws on shape conflict when $label", ({ name, first, second }) => {
      component(name, first);

      expect(() => {
        component(name, second);
      }).toThrow(name);
    });

    it("throws on shape conflict when only ref-ness differs", () => {
      component("IdempotentSpec_RefMismatch", { x: ref() });

      expect(() => {
        // @ts-expect-error an undefined default matches everything about a ref field but the ref flag
        component("IdempotentSpec_RefMismatch", { x: undefined });
      }).toThrow("IdempotentSpec_RefMismatch");
    });
  });
});

describe("column widths", () => {
  it("unwraps the marker to its numeric default", () => {
    const Comp = component("WidthDefault", { value: f32(1.5) });

    expect(asMutableDescriptor(Comp).__ecstatic_defaults["value"]).toBe(1.5);
  });

  it.each([
    { label: "f32", fieldDefault: f32(1), ctor: Float32Array },
    { label: "f64", fieldDefault: f64(1), ctor: Float64Array },
    { label: "i32", fieldDefault: i32(1), ctor: Int32Array },
    { label: "i16", fieldDefault: i16(1), ctor: Int16Array },
    { label: "i8", fieldDefault: i8(1), ctor: Int8Array },
    { label: "u32", fieldDefault: u32(1), ctor: Uint32Array },
    { label: "u16", fieldDefault: u16(1), ctor: Uint16Array },
    { label: "u8", fieldDefault: u8(1), ctor: Uint8Array },
    { label: "unmarked_number", fieldDefault: 1, ctor: Float64Array },
    { label: "unmarked_boolean", fieldDefault: false, ctor: Uint8Array },
  ])("stores the column constructor of a $label default", ({ label, fieldDefault, ctor }) => {
    const Comp = component(`WidthCtor_${label}`, { x: fieldDefault });

    expect(asMutableDescriptor(Comp).__ecstatic_column_ctor).toStrictEqual([ctor]);
  });
});

describe("isComponentDescriptor", () => {
  it("returns true for valid component descriptors", () => {
    const { DescValid: Comp } = components({ DescValid: { x: 0 } });

    expect(isComponentDescriptor(Comp)).toBe(true);
  });

  it.each([
    { label: "null", value: null },
    { label: "undefined", value: undefined },
    {
      label: "an object with partial descriptor properties",
      value: { __ecstatic_name: "Partial" /* missing __ecstatic_fields */ },
    },
  ])("returns false for $label", ({ value }) => {
    expect(isComponentDescriptor(value)).toBe(false);
  });
});

describe("isFieldDescriptor", () => {
  it("returns true for field descriptors", () => {
    const { FieldDesc: Comp } = components({ FieldDesc: { x: 0 } });

    expect(isFieldDescriptor(Comp.x)).toBe(true);
  });

  it("returns false for null", () => {
    expect(isFieldDescriptor(null)).toBe(false);
  });

  it("returns false for component descriptors", () => {
    const { CompNotField: Comp } = components({ CompNotField: { x: 0 } });

    expect(isFieldDescriptor(Comp)).toBe(false);
  });
});
