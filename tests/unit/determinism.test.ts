import { assert, describe, expect, it } from "vitest";

import { mulberry32 } from "../../benchmarks/random.js";
import {
  alive,
  archetype,
  components,
  createWorld,
  despawn,
  disable,
  each,
  enable,
  type EntityId,
  getResource,
  getSources,
  link,
  query,
  querySources,
  register,
  relation,
  resource,
  setResource,
  spawn,
  spawnMany,
  unlink,
} from "../../src/ecstatic/index.js";

const {
  DetPosition: Position,
  DetVelocity: Velocity,
  DetTag: Tag,
} = components({
  DetPosition: { x: 0, y: 0 },
  DetVelocity: { vx: 0, vy: 0 },
  DetTag: {},
});
const Owns = relation("DetOwns");
const Score = resource("DetScore", { value: 0 });

interface Trace {
  spawnedIds: EntityId[];
  spawnManyIds: number[];
  eachOrder: number[];
  taggedOrder: number[];
  queryOrder: number[];
  querySourcesOrder: number[];
  getSourcesResult: number[];
  aliveResults: boolean[];
  resourceValue: number;
}

/** Runs the same scripted operations in a fresh world and records everything they return or visit. */
function runOpScript(seed: number): Trace {
  const world = createWorld();
  const pvStorage = register(world, archetype([Position, Velocity], [Tag]));
  const ownedStorage = register(world, archetype([Position], [Owns]));
  const simpleStorage = register(world, archetype([Position]));
  const rng = mulberry32(seed);

  const trace: Trace = {
    spawnedIds: [],
    spawnManyIds: [],
    eachOrder: [],
    taggedOrder: [],
    queryOrder: [],
    querySourcesOrder: [],
    getSourcesResult: [],
    aliveResults: [],
    resourceValue: 0,
  };

  for (let i = 0; i < 8; i++) {
    const x = Math.floor(rng() * 100);
    const y = Math.floor(rng() * 100);
    const id = spawn(pvStorage, {
      DetPosition: { x, y },
      DetVelocity: { vx: x + 1, vy: y + 1 },
    });
    trace.spawnedIds.push(id);
  }

  const batchIds = spawnMany(pvStorage, 4);
  trace.spawnManyIds.push(...batchIds);

  const despawnCount = 3;
  for (let i = 0; i < despawnCount; i++) {
    const idx = Math.floor(rng() * trace.spawnedIds.length);
    const id = trace.spawnedIds[idx];
    assert(id != null);
    if (alive(pvStorage, id)) {
      despawn(pvStorage, id);
    }
  }

  each(pvStorage, (e) => {
    if (rng() > 0.5) {
      enable(pvStorage, e.id, Tag);
    }
  });
  each(pvStorage, (e) => {
    if (rng() > 0.7) {
      disable(pvStorage, e.id, Tag);
    }
  });

  // Owns is an optional relation, so link/unlink toggles it on the owned entities.
  const target1 = spawn(simpleStorage);
  const target2 = spawn(simpleStorage);
  const owned1 = spawn(ownedStorage);
  const owned2 = spawn(ownedStorage);
  const owned3 = spawn(ownedStorage);

  link(world, owned1, Owns, target1);
  link(world, owned2, Owns, target1);
  link(world, owned3, Owns, target2);

  link(world, owned2, Owns, target2);
  unlink(world, owned3, Owns);

  setResource(world, Score, { value: 42 });

  each(pvStorage, (e) => {
    trace.eachOrder.push(e.id);
  });

  each(pvStorage, { all: [Tag] }, (e) => {
    trace.taggedOrder.push(e.id);
  });

  query(world, [Position], (e) => {
    trace.queryOrder.push(e.id);
  });

  querySources(world, Owns, target2, (e) => {
    trace.querySourcesOrder.push(e.id);
  });

  trace.getSourcesResult = [...getSources(world, Owns, target1)];

  for (const id of trace.spawnedIds) {
    trace.aliveResults.push(alive(pvStorage, id));
  }

  trace.resourceValue = getResource(world, Score).value;

  return trace;
}

describe("determinism", () => {
  describe("replay produces identical traces", () => {
    it("two independent worlds with the same op script yield identical traces", () => {
      const seed = 12345;

      const traceA = runOpScript(seed);
      const traceB = runOpScript(seed);

      expect(traceA).toStrictEqual(traceB);
    });

    it("traces are non-trivial (entities were actually spawned, despawned, and visited)", () => {
      const trace = runOpScript(12345);

      expect(trace.spawnedIds.length).toBe(8);
      expect(trace.spawnManyIds.length).toBe(4);
      expect(trace.eachOrder.length).toBeGreaterThan(0);
      expect(trace.taggedOrder.length).toBeGreaterThan(0);
      expect(trace.taggedOrder.length).toBeLessThan(trace.eachOrder.length);
      expect(trace.queryOrder.length).toBeGreaterThan(0);
      expect(trace.aliveResults.filter((a) => !a).length).toBeGreaterThan(0);
      expect(trace.resourceValue).toBe(42);
    });
  });
});
