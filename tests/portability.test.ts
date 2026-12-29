import { runInNewContext } from "node:vm";

import { build, type BuildResult } from "esbuild";
import { assert, describe, expect, it } from "vitest";

type VmEcs = typeof import("../src/ecstatic/index.js");

async function buildBundle(define?: Record<string, string>): Promise<BuildResult> {
  return build({
    entryPoints: ["src/ecstatic/index.ts"],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "ecstatic",
    write: false,
    ...(define !== undefined ? { define } : {}),
  });
}

function evalInBareContext(bundle: BuildResult): VmEcs {
  const outputFiles = bundle.outputFiles;
  assert(outputFiles != null);
  const firstFile = outputFiles[0];
  assert(firstFile != null);
  const code = new TextDecoder().decode(firstFile.contents);
  const context: Record<string, unknown> = {};
  runInNewContext(code, context);
  return (context as { ecstatic: VmEcs }).ecstatic;
}

describe("portability", () => {
  describe("bare VM (no Node globals)", () => {
    it("runs an end-to-end ECS workflow without process or require", async () => {
      const bundle = await buildBundle();
      const ecs = evalInBareContext(bundle);

      const { PortVmPosition: Position } = ecs.components({
        PortVmPosition: { x: 0, y: 0 },
      });

      const Arch = ecs.archetype([Position]);
      const world = ecs.createWorld();
      const storage = ecs.register(world, Arch);

      const id = ecs.spawn(storage, { PortVmPosition: { x: 10, y: 20 } });

      const visited: number[] = [];
      ecs.each(storage, (e) => {
        visited.push(e.id);
        expect(e.PortVmPosition.x).toBe(10);
        expect(e.PortVmPosition.y).toBe(20);
      });

      expect(visited).toStrictEqual([id]);
    });

    it("throws on stale entity access when DEBUG is true", async () => {
      const bundle = await buildBundle();
      const ecs = evalInBareContext(bundle);

      const { PortStalePos: Position } = ecs.components({
        PortStalePos: { x: 0, y: 0 },
      });

      const Arch = ecs.archetype([Position]);
      const world = ecs.createWorld();
      const storage = ecs.register(world, Arch);

      const id = ecs.spawn(storage);
      ecs.despawn(storage, id);

      expect(() => {
        ecs.get(storage, id, Position.x);
      }).toThrow("stale entity ID");
    });
  });

  describe("stripped bundle (NDEBUG defined)", () => {
    it("does not throw on stale entity access", async () => {
      const bundle = await buildBundle({ NDEBUG: "true" });
      const ecs = evalInBareContext(bundle);

      const { PortStrippedPos: Position } = ecs.components({
        PortStrippedPos: { x: 0, y: 0 },
      });

      const Arch = ecs.archetype([Position]);
      const world = ecs.createWorld();
      const storage = ecs.register(world, Arch);

      const id = ecs.spawn(storage);
      ecs.despawn(storage, id);

      expect(() => {
        ecs.get(storage, id, Position.x);
      }).not.toThrow();
    });
  });
});
