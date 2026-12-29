import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openSession, type Session } from "../../../src/plugin/optimizer/session.js";
import { ServedProject } from "../../../src/plugin/served-project.js";
import { appTsconfig, closeProject, SPAWN_TIMEOUT_MS, writeProject } from "../optimizer/project.js";

/** A program module as a Windows session names it. */
const NATIVE_MODULE = "C:\\work\\app\\main.ts";

/** A declaration file as a Windows session names it. */
const NATIVE_DECLARATION = "C:\\work\\app\\types.d.ts";

/** Passed to ServedProject so the Windows key rules run on every host platform. */
const WINDOWS_SEPARATOR = "\\";

describe("ServedProject over a session that names its files the Windows way", () => {
  let session: Session;

  beforeAll(async () => {
    const root = writeProject({
      "tsconfig.json": appTsconfig(),
      "app/main.ts": "export {};\n",
    });
    session = await openSession(join(root, "tsconfig.json"));
  }, SPAWN_TIMEOUT_MS);

  afterAll(() => closeProject(session));

  it("matches a Vite id to the program file it names", () => {
    const project = new ServedProject(session, [NATIVE_MODULE], WINDOWS_SEPARATOR);

    const file = project.programFile("c:/work/app/main.ts");

    expect(file).toBe(NATIVE_MODULE);
  });

  it("matches no program file for a declaration file", () => {
    const project = new ServedProject(session, [NATIVE_DECLARATION], WINDOWS_SEPARATOR);

    const file = project.programFile("c:/work/app/types.d.ts");

    expect(file).toBeUndefined();
  });

  it("tells the session of a change under the file's own name", () => {
    const notify = vi.spyOn(session, "notifyChanged");
    const project = new ServedProject(session, [NATIVE_MODULE], WINDOWS_SEPARATOR);

    project.changed("c:/work/app/main.ts");

    expect(notify.mock.calls).toStrictEqual([[[NATIVE_MODULE]]]);
  });
});
