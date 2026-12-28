import { sep } from "node:path";

import { describe, expect, it } from "vitest";

import {
  compilerFileName,
  fileKey,
  nativeFileName,
} from "../../../src/plugin/optimizer/file-names.js";

describe("nativeFileName", () => {
  it.each([
    {
      platform: "Windows",
      separator: "\\",
      compiler: "C:/app/uses.ts",
      native: "C:\\app\\uses.ts",
    },
    { platform: "POSIX", separator: "/", compiler: "/app/uses.ts", native: "/app/uses.ts" },
  ])("spells a compiler file name with the separator of $platform", (row) => {
    expect(nativeFileName(row.compiler, row.separator)).toBe(row.native);
  });
});

describe("compilerFileName", () => {
  it.each([
    {
      platform: "Windows",
      separator: "\\",
      native: "C:\\app\\uses.ts",
      compiler: "C:/app/uses.ts",
    },
    { platform: "POSIX", separator: "/", native: "/app/a\\b.ts", compiler: "/app/a\\b.ts" },
  ])("spells a file name of $platform with `/` separators", (row) => {
    expect(compilerFileName(row.native, row.separator)).toBe(row.compiler);
  });
});

describe("fileKey", () => {
  it("gives a Vite id the key of the native path that spells the drive letter in the other case", () => {
    const key = fileKey("c:/work/app/main.ts", "\\");

    expect(key).toBe(fileKey("C:\\work\\app\\main.ts", "\\"));
  });

  it("keeps a POSIX path as written", () => {
    const key = fileKey("/app/A\\b.ts", "/");

    expect(key).toBe("/app/A\\b.ts");
  });

  it("gives Windows paths that differ past the drive letter in case alone different keys", () => {
    const key = fileKey("C:/work/App/main.ts", "\\");

    expect(key).not.toBe(fileKey("C:/work/app/main.ts", "\\"));
  });

  it("splits names at the platform's separator by default", () => {
    const name = "C:\\work\\App\\main.ts";

    const key = fileKey(name);

    expect(key).toBe(fileKey(name, sep));
  });
});
