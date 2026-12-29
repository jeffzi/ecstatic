import { describe, expect, it } from "vitest";

import {
  archetype,
  components,
  countSources,
  createWorld,
  despawn,
  type EntityId,
  hasSources,
  link,
  register,
  relation,
  spawn,
  type World,
} from "../../src/ecstatic/index.js";
import { spendGenerations } from "./fixtures.js";

const { WrapSpec_Comp } = components({ WrapSpec_Comp: { x: 0, y: 0 } });
const WrapSpec_Rel = relation("WrapSpec_Rel");

/**
 * World where `held` is a dead id whose slot is free and whose next id is `held` again.
 *
 * The slot was despawned 1,023 times in total, each despawn but the last
 * followed by a respawn, so its generation wrapped back to the one `held`
 * carries. `source` is a live entity able to link through `WrapSpec_Rel`.
 */
function createWrappedFreeTarget() {
  const world = createWorld();
  const storage = register(world, archetype([WrapSpec_Comp], [WrapSpec_Rel]));
  const source = spawn(storage, { WrapSpec_Comp: { x: 1, y: 2 } });
  const held = spawn(storage);
  despawn(storage, spendGenerations(storage, held));
  return { held, source, storage, world };
}

/** Links `source` to `target` through `WrapSpec_Rel`, discarding the error a rejected link throws. */
function attemptLink(world: World, source: EntityId, target: EntityId): void {
  try {
    link(world, source, WrapSpec_Rel, target);
  } catch {
    // A rejected link is the case under test: only its side effects matter.
  }
}

describe("a dead id whose slot is free after the generation wraps", () => {
  it("is a stale link target #checked", () => {
    const { held, source, world } = createWrappedFreeTarget();

    expect(() => {
      link(world, source, WrapSpec_Rel, held);
    }).toThrow("WrapSpec_Rel");
  });

  it("reports no sources after an attempt to link to it", () => {
    const { held, source, world } = createWrappedFreeTarget();

    attemptLink(world, source, held);

    expect(hasSources(world, WrapSpec_Rel, held)).toBe(false);
  });

  it("leaves no sources for the slot's next occupant after a rejected link #checked", () => {
    const { held, source, storage, world } = createWrappedFreeTarget();
    attemptLink(world, source, held);

    const next = spawn(storage);

    expect(countSources(world, WrapSpec_Rel, next)).toBe(0);
  });
});
