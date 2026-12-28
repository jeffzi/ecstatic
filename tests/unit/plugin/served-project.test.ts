import { describe, expect, it } from "vitest";

import type { Session } from "../../../src/plugin/optimizer/session.js";
import { ServedProject } from "../../../src/plugin/served-project.js";

/** A program module as a Windows session names it. */
const NATIVE_MODULE = "C:\\work\\app\\main.ts";

/** A declaration file as a Windows session names it. */
const NATIVE_DECLARATION = "C:\\work\\app\\types.d.ts";

/** Passed to ServedProject so the Windows key rules run on every host platform. */
const WINDOWS_SEPARATOR = "\\";

/** A session that answers no request and records every change it is told of. */
function recordingSession(notified: string[][]): Session {
  const unanswered = (): Promise<never> => Promise.reject(new Error("banana: no compiler"));
  return {
    tsconfig: "C:\\work\\tsconfig.json",
    update: unanswered,
    notifyChanged: (files) => {
      notified.push([...files]);
    },
    parse: unanswered,
    parseText: unanswered,
    print: unanswered,
    close: async () => {},
  };
}

describe("ServedProject", () => {
  describe("over a session that names its files the Windows way", () => {
    it("matches a Vite id to the program file it names", () => {
      const project = new ServedProject(recordingSession([]), [NATIVE_MODULE], WINDOWS_SEPARATOR);

      const file = project.programFile("c:/work/app/main.ts");

      expect(file).toBe(NATIVE_MODULE);
    });

    it("matches no program file for a declaration file", () => {
      const project = new ServedProject(
        recordingSession([]),
        [NATIVE_DECLARATION],
        WINDOWS_SEPARATOR,
      );

      const file = project.programFile("c:/work/app/types.d.ts");

      expect(file).toBeUndefined();
    });

    it("tells the session of a change under the file's own name", async () => {
      const notified: string[][] = [];
      const project = new ServedProject(
        recordingSession(notified),
        [NATIVE_MODULE],
        WINDOWS_SEPARATOR,
      );

      await project.changed("c:/work/app/main.ts", "delete");

      expect(notified).toStrictEqual([[NATIVE_MODULE]]);
    });
  });
});
