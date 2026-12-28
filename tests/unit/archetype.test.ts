import { describe, expect, it } from "vitest";

import { archetype } from "../../src/ecstatic/archetype.js";
import { type ComponentDescriptor, component, components } from "../../src/ecstatic/component.js";
import { asMutableDescriptor } from "./fixtures.js";

describe("archetype", () => {
  describe("basic construction", () => {
    it("returns the same descriptor object for the same component lists", () => {
      const { ArchTestCanon_A: A } = components({
        ArchTestCanon_A: { x: 0 },
      });
      const { ArchTestCanon_B: B } = components({
        ArchTestCanon_B: { y: 0 },
      });

      const arch1 = archetype([A, B]);
      const arch2 = archetype([A, B]);
      expect(arch1).toBe(arch2);
    });

    it("creates distinct descriptors for different component lists", () => {
      const { ArchTestDist_A: A } = components({
        ArchTestDist_A: { x: 0 },
      });
      const { ArchTestDist_B: B } = components({
        ArchTestDist_B: { y: 0 },
      });
      const { ArchTestDist_C: C } = components({
        ArchTestDist_C: { z: 0 },
      });

      const arch1 = archetype([A, B]);
      const arch2 = archetype([A, C]);
      expect(arch1).not.toBe(arch2);
    });

    it("creates distinct descriptors for a component listed as required and as optional", () => {
      const { ArchTestRole_A: A, ArchTestRole_B: B } = components({
        ArchTestRole_A: { x: 0 },
        ArchTestRole_B: { y: 0 },
      });

      const optionalB = archetype([A], [B]);
      const requiredB = archetype([A, B]);

      expect(optionalB).not.toBe(requiredB);
    });
  });

  describe("optional bits", () => {
    it("assigns bits 1, 2, 4, ... in declaration order", () => {
      const { ArchTestBits_A: A } = components({
        ArchTestBits_A: { x: 0 },
      });
      const { ArchTestBits_B: B } = components({
        ArchTestBits_B: { y: 0 },
      });
      const { ArchTestBits_C: C } = components({
        ArchTestBits_C: { z: 0 },
      });

      const arch = archetype([A], [B, C]);

      expect(arch.optionalBits.get("ArchTestBits_B")).toBe(1);
      expect(arch.optionalBits.get("ArchTestBits_C")).toBe(2);
      expect(arch.optionalBitLookup.get(B)).toBe(1);
      expect(arch.optionalBitLookup.get(C)).toBe(2);
    });
  });

  describe("reserved names check", () => {
    it("rejects a component named after an Object.prototype member", () => {
      const Comp = component("hasOwnProperty", { x: 0 });

      expect(() => archetype([Comp])).toThrow(
        "component name hasOwnProperty is reserved on archetypes",
      );
    });
  });

  describe("duplicate component detection", () => {
    it("rejects two distinct descriptors sharing a name in both the required and optional lists", () => {
      const first = component("ArchTestDupName", { x: 0 });
      const second = component("ArchTestDupName_Twin", { x: 0 });
      asMutableDescriptor(second).__ecstatic_name = "ArchTestDupName";

      expect(() => archetype([first], [second])).toThrow(
        "duplicate component ArchTestDupName in archetype",
      );
    });
  });

  describe("optional bit limit", () => {
    /** Declares `count` distinct components, named by `prefix` and their position. */
    function declareComponents(prefix: string, count: number): ComponentDescriptor[] {
      return Array.from({ length: count }, (_, i) => component(`${prefix}_${i}`, { val: i }));
    }

    it("errors when more than 32 optional components", () => {
      const Req = component("ArchTestMax_Req", { x: 0 });
      const optionals = declareComponents("ArchTestMax_Opt", 33);

      expect(() => {
        archetype([Req], optionals);
      }).toThrow(/archetype supports at most 32 optional components/);
    });

    it("accepts exactly 32 optional components", () => {
      const optionals = declareComponents("ArchTestLimit_Opt", 32);

      const arch = archetype([], optionals);

      expect(arch.optionals).toHaveLength(32);
    });
  });

  describe("entry check", () => {
    it("rejects an entry that is not a component descriptor", () => {
      expect(() => {
        // @ts-expect-error a plain object is no component descriptor
        archetype([{ x: 0 }]);
      }).toThrow("expected ComponentDescriptor");
    });
  });

  describe("descriptor immutability", () => {
    it("keeps its component lists when the caller mutates the arrays it passed", () => {
      const {
        ArchTestOwn_Req: Req,
        ArchTestOwn_Opt: Opt,
        ArchTestOwn_Late: Late,
      } = components({ ArchTestOwn_Req: { x: 0 }, ArchTestOwn_Opt: {}, ArchTestOwn_Late: {} });
      const required: ComponentDescriptor[] = [Req];
      const optionals: ComponentDescriptor[] = [Opt];
      const arch = archetype(required, optionals);

      required.push(Late);
      optionals.push(Late);

      expect(arch.components).toStrictEqual([Req]);
      expect(arch.optionals).toStrictEqual([Opt]);
    });
  });
});
