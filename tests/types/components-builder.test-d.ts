import { describe, expectTypeOf, it } from "vitest";

import {
  type Component,
  component,
  components,
  f32,
  ref,
  type Tag,
} from "../../src/ecstatic/index.js";

interface Handle {
  readonly __handle: unique symbol;
}

describe("components", () => {
  it("infers component descriptors from object keys", () => {
    const defs = components({ CbPosition: { x: 0, y: 0 } });

    expectTypeOf(defs.CbPosition).toEqualTypeOf<
      Component<"CbPosition", { x: number; y: number }>
    >();
  });

  it("infers tags from empty objects", () => {
    const defs = components({ CbStunned: {} });

    expectTypeOf(defs.CbStunned).toEqualTypeOf<Tag<"CbStunned">>();
  });

  it("rejects null entries", () => {
    // @ts-expect-error null entries are not valid field records
    components({ CbBad: null });
  });
});

describe("component", () => {
  it("infers a tag when fields are omitted", () => {
    const Stunned = component("CbSingleStunned");

    expectTypeOf(Stunned).toEqualTypeOf<Tag<"CbSingleStunned">>();
  });

  it("infers a tag from empty fields", () => {
    const OnFire = component("CbSingleOnFire", {});

    expectTypeOf(OnFire).toEqualTypeOf<Tag<"CbSingleOnFire">>();
  });

  it("rejects null fields", () => {
    // @ts-expect-error null fields are not a valid field record
    component("CbSingleBad", null);
  });
});

describe("ref<T>()", () => {
  it("allows component with ref field", () => {
    const WithHandle = component("CbWithHandle", { handle: ref<Handle>() });

    expectTypeOf(WithHandle).toEqualTypeOf<
      Component<"CbWithHandle", { handle: Handle | undefined }>
    >();
  });

  it("rejects object defaults in component", () => {
    // @ts-expect-error object defaults not allowed: only scalars, width markers, and refs
    component("CbBadDefaults", { config: { a: 1, b: 2 } });
  });
});

describe("component field defaults", () => {
  it("allows scalar field defaults", () => {
    const Scalars = component("CbScalars", { x: 0, y: 0, name: "", active: true });

    expectTypeOf(Scalars).toEqualTypeOf<
      Component<"CbScalars", { active: boolean; name: string; x: number; y: number }>
    >();
  });
});

describe("width markers infer number field types", () => {
  it("a width-marked default produces a number field", () => {
    const Packed = component("CbPacked", { a: f32(0) });

    expectTypeOf(Packed).toEqualTypeOf<Component<"CbPacked", { a: number }>>();
  });
});
