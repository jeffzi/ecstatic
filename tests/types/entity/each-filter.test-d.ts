import { describe, expectTypeOf, it } from "vitest";

import type { EachView, ViewApplyFilter } from "../../../src/ecstatic/entity/each.js";
import type { QueryFilter } from "../../../src/ecstatic/index.js";
import { archetype, createWorld, each, register } from "../../../src/ecstatic/index.js";
import { OnFire, Position, Shield, Stunned, Velocity } from "../_fixtures.js";

describe("each filter typing", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position, OnFire], [Shield, Stunned]));

  it("promotes all-filter data optionals to their fields record", () => {
    each(storage, { all: [Shield] }, (e) => {
      expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number }>();
    });
    each(storage, [Shield], (e) => {
      expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number }>();
    });
  });

  it("rejects an assignment to a slot the all filter promotes", () => {
    each(storage, { all: [Shield, Stunned] }, (e) => {
      // @ts-expect-error a promoted data slot is read-only — write its fields instead
      e.Shield = { hp: 1 };
      // @ts-expect-error a promoted tag slot is read-only
      e.Stunned = true;
    });
  });

  it("removes none-filter components from the view", () => {
    each(storage, { none: [Stunned] }, (e) => {
      // @ts-expect-error Stunned is removed from the view by the none filter
      e.Stunned;
    });
  });

  it("keeps any-filter components optional", () => {
    each(storage, { any: [Shield, Stunned] }, (e) => {
      expectTypeOf(e.Stunned).toEqualTypeOf<true | undefined>();
    });
  });

  it("rejects a filter that is neither a non-empty array nor a record", () => {
    // @ts-expect-error a bare component is not a filter — wrap it in an array
    each(storage, Shield, () => {});
    // @ts-expect-error the empty tuple is not a valid filter
    each(storage, [], () => {});
  });

  it("shapes the view by each member of a union of filters", () => {
    type View = EachView<typeof storage.archetype>;
    type All = { all: [typeof Shield] };
    type None = { none: [typeof Stunned] };

    expectTypeOf<ViewApplyFilter<View, All | None>>().toEqualTypeOf<
      ViewApplyFilter<View, All> | ViewApplyFilter<View, None>
    >();
  });

  it("distributes promotion and removal over a multi-storage union", () => {
    const other = register(world, archetype([Position], [Shield]));

    each([storage, other], { all: [Shield] }, (e) => {
      expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number }>();
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
    });
    each([storage, other], { none: [Shield] }, (e) => {
      expectTypeOf(e.Position).toEqualTypeOf<{ x: number; y: number }>();
      // @ts-expect-error Shield is removed from every union member by the none filter
      e.Shield;
    });
  });

  // Keep these assertions in their own block: they are the only coverage of
  // reachability pruning.
  describe("reachability pruning", () => {
    it("drops union members whose archetype cannot match an all-axis component", () => {
      const withStunned = register(world, archetype([Position], [Stunned]));

      // Shield exists only on `storage`: the withStunned member is pruned, so
      // Shield promotes cleanly instead of erroring on the unmatchable member.
      each([storage, withStunned], { all: [Shield] }, (e) => {
        expectTypeOf(e.Shield).toEqualTypeOf<{ hp: number }>();
      });
    });

    it("drops union members with a none-axis component that is required", () => {
      const fireproof = register(world, archetype([Position, Velocity]));

      // OnFire is required on `storage`, so a {none: [OnFire]} filter can
      // never match it — only the fireproof member's view survives.
      each([storage, fireproof], { none: [OnFire] }, (e) => {
        expectTypeOf(e.Velocity).toEqualTypeOf<{ vx: number; vy: number }>();
      });
    });
  });

  it("requires a non-empty all axis of a QueryFilter", () => {
    const q: QueryFilter = { all: [Shield] };
    q;
    // @ts-expect-error QueryFilter requires a non-empty all axis
    const missingAll: QueryFilter = { any: [Shield] };
    missingAll;
    // @ts-expect-error QueryFilter rejects an empty all axis
    const emptyAll: QueryFilter = { all: [] };
    emptyAll;
  });
});
