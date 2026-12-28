import { describe, expect, it } from "vitest";

import {
  archetype,
  components,
  createWorld,
  despawn,
  getSources,
  register,
  relation,
  spawn,
} from "../../src/ecstatic/index.js";

const { GSSpec_Comp, GSSpec_Comp2 } = components({
  GSSpec_Comp: { val: 0 },
  GSSpec_Comp2: { y: 0 },
});

const GSSpec_Rel = relation("GSSpec_Rel");

describe("getSources", () => {
  it("works across multiple archetypes", () => {
    const world = createWorld();
    const simpleStorage = register(world, archetype([GSSpec_Comp]));
    const storage1 = register(world, archetype([GSSpec_Comp, GSSpec_Rel]));
    const storage2 = register(world, archetype([GSSpec_Comp2, GSSpec_Rel]));

    const target = spawn(simpleStorage);
    const source1 = spawn(storage1, { GSSpec_Rel: { target } });
    const source2 = spawn(storage2, { GSSpec_Rel: { target } });

    const result = getSources(world, GSSpec_Rel, target);

    expect(result.length).toBe(2);
    expect(result).toContain(source1);
    expect(result).toContain(source2);
  });

  it("fills the provided out array and returns the same reference", () => {
    const world = createWorld();
    const simpleStorage = register(world, archetype([GSSpec_Comp]));
    const storage = register(world, archetype([GSSpec_Comp, GSSpec_Rel]));

    const target = spawn(simpleStorage);
    const source1 = spawn(storage, { GSSpec_Rel: { target } });
    const source2 = spawn(storage, { GSSpec_Rel: { target } });

    const out = [source1, source1, source1, source1];
    const result = getSources(world, GSSpec_Rel, target, out);

    expect(result).toBe(out);
    expect(result.length).toBe(2);
    expect(result).toContain(source1);
    expect(result).toContain(source2);
  });

  it("empties the out array on a stale target", () => {
    const world = createWorld();
    const simpleStorage = register(world, archetype([GSSpec_Comp]));
    const storage = register(world, archetype([GSSpec_Comp, GSSpec_Rel]));

    const target = spawn(simpleStorage);
    const source = spawn(storage, { GSSpec_Rel: { target } });
    const out = [source];
    despawn(simpleStorage, target);

    const result = getSources(world, GSSpec_Rel, target, out);

    expect(result).toBe(out);
    expect(result.length).toBe(0);
  });
});
