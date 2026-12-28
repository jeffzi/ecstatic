import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
