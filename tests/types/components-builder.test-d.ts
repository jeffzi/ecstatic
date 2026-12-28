import { describe, expectTypeOf, it } from "vitest";

import type { ComponentFields } from "../../src/ecstatic/component.js";
import {
  alive,
  archetype,
  type Component,
  component,
  components,
  createWorld,
  each,
  type EntityId,
  f32,
  get,
  ref,
  register,
  relation,
  set,
  spawn,
  type Tag,
} from "../../src/ecstatic/index.js";

interface Handle {
  readonly __handle: unique symbol;
}

type Seconds = number & { readonly __unit: "seconds" };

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

describe("branded number defaults", () => {
  const Target = component("CbTarget", { entity: 0 as EntityId });
  const Tether = relation("CbTether", [], { anchor: 0 as EntityId });
  const world = createWorld();
  const missiles = register(world, archetype([Target, Tether]));
  const id = spawn(missiles, { CbTether: { target: 0 as EntityId } });

  it("keep their brand in the component's fields", () => {
    expectTypeOf<ComponentFields<typeof Target>>().toEqualTypeOf<{ entity: EntityId }>();
  });

  it("keep a brand other than EntityId", () => {
    const Cooldown = component("CbCooldown", { left: 0 as Seconds });

    expectTypeOf(Cooldown).toEqualTypeOf<Component<"CbCooldown", { left: Seconds }>>();
  });

  it("read through get as an id alive accepts", () => {
    alive(world, get(missiles, id, Target.entity));
    alive(world, get(missiles, id, Tether.anchor));
  });

  it("reject a raw number through set", () => {
    set(missiles, id, Target.entity, id);
    // @ts-expect-error a raw number is not an EntityId
    set(missiles, id, Target.entity, 5);
    // @ts-expect-error a raw number is not an EntityId
    set(missiles, id, Target, { entity: 5 });
  });

  it("read through a view's slots as branded numbers", () => {
    each(missiles, (e) => {
      expectTypeOf(e.CbTarget).toEqualTypeOf<{ entity: EntityId }>();
      expectTypeOf(e.CbTether).toEqualTypeOf<{ anchor: EntityId }>();
    });
  });
});

describe("unbranded number defaults", () => {
  it("widen a union of numeric literals to number", () => {
    const Phase = component<"CbPhase", { step: 0 | 1 }>("CbPhase", { step: 0 });

    expectTypeOf(Phase).toEqualTypeOf<Component<"CbPhase", { step: number }>>();
  });

  it("leave an any default as any", () => {
    const Loose = component("CbLoose", { value: JSON.parse("0") });

    expectTypeOf<ComponentFields<typeof Loose>["value"]>().toBeAny();
  });
});
