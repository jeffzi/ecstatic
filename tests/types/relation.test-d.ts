import { describe, expectTypeOf, it } from "vitest";

import type { FieldDescriptor } from "../../src/ecstatic/component.js";
import {
  component,
  type EntityId,
  ref,
  type Relation,
  relation,
} from "../../src/ecstatic/index.js";

interface Handle {
  readonly kind: "handle";
}

const RelTypeSpec_Comp = component("RelTypeSpec_Comp", { x: 0 });

const Pure = relation("RelTypeSpec_Pure");
const Data = relation("RelTypeSpec_Data", { offsetX: 0 });

describe("relation", () => {
  it("types Rel.target as an EntityId-valued field descriptor", () => {
    expectTypeOf(Pure.target).toExtend<FieldDescriptor<EntityId>>();
  });

  it("types data fields as field descriptors", () => {
    expectTypeOf(Data.offsetX).toEqualTypeOf<FieldDescriptor<number>>();
  });

  it("rejects a target key in defaults at compile time", () => {
    // @ts-expect-error target is a reserved relation field name
    relation("RelTypeSpec_BadTarget2", { target: 0 });
    // @ts-expect-error target is a reserved relation field name
    relation("RelTypeSpec_BadTarget3", [RelTypeSpec_Comp], { target: 0 });
  });

  it("distinguishes relations from plain components", () => {
    expectTypeOf(RelTypeSpec_Comp).not.toExtend<Relation>();
    expectTypeOf(Pure).toExtend<Relation>();
  });
});

describe("ref fields in relation", () => {
  it("types the ref field descriptor value as T | undefined", () => {
    const RefRel = relation("RelTypeSpec_RefRel", [], { handle: ref<Handle>() });

    expectTypeOf(RefRel.handle).toEqualTypeOf<FieldDescriptor<Handle | undefined>>();
  });

  it("rejects object defaults in relation()", () => {
    // @ts-expect-error object defaults are not supported — use ref<T>()
    relation("RelTypeSpec_BadObj", { nested: { x: 1 } });
    // @ts-expect-error object defaults are not supported — use ref<T>()
    relation("RelTypeSpec_BadObj2", [RelTypeSpec_Comp], { nested: { x: 1 } });
  });
});
