import { writeFileSync } from "node:fs";

import { API } from "typescript/async";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { loadDebug } from "../../../../src/plugin/optimizer/emit/debug.js";
import type { Session } from "../../../../src/plugin/optimizer/session.js";
import {
  appTsconfig,
  closeProject,
  openProject,
  projectPath,
  SPAWN_TIMEOUT_MS,
  writeProject,
} from "../project.js";

const DEBUG_FILE = "src/ecstatic/debug.ts";

let session: Session;

beforeAll(async () => {
  ({ session } = await openProject({
    "tsconfig.json": appTsconfig(),
    "app/main.ts": "export const main = 1;\n",
  }));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/**
 * Counts the parses requested of the compiler until the current test finishes.
 *
 * @returns Reads the count so far.
 */
function recordParses(): () => number {
  const spies = [
    vi.spyOn(API.prototype, "createSourceFile"),
    vi.spyOn(API.prototype, "createSourceFileFromFile"),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
  });
  return () => spies.reduce((count, spy) => count + spy.mock.calls.length, 0);
}

describe("loadDebug", () => {
  describe("when the runtime root declares a top-level DEBUG with an initializer", () => {
    it("copies the initializer of a later declaration of a list, after other statements", async () => {
      const root = writeProject({
        [DEBUG_FILE]:
          "export function checks(): boolean {\n    return true;\n}\nlet ready = 1, DEBUG = ready > 0;\n",
      });

      const debug = await loadDebug(session, root);

      expect(debug.getText()).toBe("ready > 0");
    });

    it("parses an unchanged module once, however often it is loaded", async () => {
      const root = writeProject({ [DEBUG_FILE]: "export const DEBUG = 1 > 0;\n" });
      const parses = recordParses();

      await Promise.all([loadDebug(session, root), loadDebug(session, root)]);
      await loadDebug(session, root);

      expect(parses()).toBe(1);
    });

    it("copies the edited initializer after the module changes on disk", async () => {
      const root = writeProject({ [DEBUG_FILE]: "export const DEBUG = 1 > 0;\n" });
      await loadDebug(session, root);
      writeFileSync(projectPath(root, DEBUG_FILE), "export const DEBUG = 2 > 3;\n");

      const debug = await loadDebug(session, root);

      expect(debug.getText()).toBe("2 > 3");
    });
  });

  describe("when the runtime root has no DEBUG initializer to copy", () => {
    it.each([
      { name: "no DEBUG declared", source: "export const CHECKS = true;\n" },
      {
        name: "DEBUG declared without an initializer",
        source: "export declare const DEBUG: boolean;\n",
      },
      {
        name: "DEBUG declared only inside a function",
        source:
          "export function checks(): boolean {\n    const DEBUG = true;\n    return DEBUG;\n}\n",
      },
      {
        name: "DEBUG bound only by destructuring",
        source: "export const { DEBUG } = { DEBUG: true };\n",
      },
    ])("rejects naming the file when it has $name", async ({ source }) => {
      const root = writeProject({ [DEBUG_FILE]: source });

      const loading = loadDebug(session, root);

      await expect(loading).rejects.toThrow(projectPath(root, DEBUG_FILE));
    });
  });
});
