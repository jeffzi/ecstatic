import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { checkMiseLock } from "../scripts/check-mise-lock.js";

const PLATFORMS = ["macos-arm64", "linux-x64", "windows-x64"] as const;

type Platform = (typeof PLATFORMS)[number];

interface Asset {
  url?: string;
  checksum?: string;
}

/** A complete download for one platform. */
function asset(platform: Platform): Asset {
  return {
    url: `https://example.invalid/release/${platform}.tar.gz`,
    checksum: `sha256:${platform}`,
  };
}

/**
 * One locked version of a tool, complete on every platform unless overridden.
 *
 * @param version - The entry's `version`.
 * @param overrides - Downloads that replace the complete ones; `null` omits the platform table.
 * @returns The entry, shaped as `mise.lock` holds it.
 */
function entry(
  version: string,
  overrides: Partial<Record<Platform, Asset | null>> = {},
): Record<string, unknown> {
  const locked: Record<string, unknown> = { version };
  for (const platform of PLATFORMS) {
    const override = overrides[platform];
    if (override === null) {
      continue;
    }
    locked[`platforms.${platform}`] = override ?? asset(platform);
  }
  return locked;
}

/** Renders a mise.lock with the given tools, in insertion order. */
function lockfile(tools: Record<string, unknown>): string {
  return stringify({ lockfile_version: 3, tools });
}

/** Renders a mise.toml declaring the given tools. */
function config(tools: Record<string, unknown>): string {
  return stringify({ tools });
}

/** Matches every part, in the given order, anywhere in the text. */
function inOrder(...parts: string[]): RegExp {
  const escaped = parts.map((part) => part.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`));
  return new RegExp(escaped.join(String.raw`[\s\S]*`));
}

const TASK = "aqua:go-task/task";

/** A mise.toml that declares nothing, for tests about the lockfile alone. */
const NO_TOOLS = config({});

describe("checkMiseLock", () => {
  describe("when an entry has a gap on a platform", () => {
    it.each([
      { gap: "no platform table", override: null },
      { gap: "no url", override: { checksum: "sha256:windows-x64" } },
      { gap: "no checksum", override: { url: "https://example.invalid/release/windows.zip" } },
      {
        gap: "an empty checksum",
        override: { url: "https://example.invalid/release/windows.zip", checksum: "" },
      },
    ])("throws naming the tool, version and platform when it has $gap", ({ override }) => {
      const text = lockfile({ [TASK]: [entry("3.54.0", { "windows-x64": override })] });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(`${TASK}@3.54.0 on windows-x64`);
    });

    it("names every gap in lockfile order", () => {
      const text = lockfile({
        "npm:prettier": [
          entry("3.6.2", { "windows-x64": null }),
          entry("3.5.0", { "linux-x64": { url: "https://example.invalid/release/linux.tar.gz" } }),
        ],
        [TASK]: [entry("3.54.0"), entry("3.53.1", { "macos-arm64": null })],
      });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(
        inOrder(
          "npm:prettier@3.6.2 on windows-x64",
          "npm:prettier@3.5.0 on linux-x64",
          `${TASK}@3.53.1 on macos-arm64`,
        ),
      );
    });
  });

  describe("when mise.toml declares a tool the lockfile does not lock", () => {
    it.each([
      { state: "no key", tools: {} },
      { state: "an empty entry list", tools: { [TASK]: [] } },
    ])("throws naming the tool when the lockfile has $state for it", ({ tools }) => {
      const text = lockfile(tools);

      expect(() => {
        checkMiseLock(text, PLATFORMS, config({ [TASK]: "3" }));
      }).toThrow(TASK);
    });

    it("names it after the gaps of the locked tools", () => {
      const text = lockfile({ "npm:prettier": [entry("3.6.2", { "windows-x64": null })] });

      expect(() => {
        checkMiseLock(text, PLATFORMS, config({ [TASK]: "3", "npm:prettier": "3" }));
      }).toThrow(inOrder("npm:prettier@3.6.2 on windows-x64", TASK));
    });
  });

  describe("when every tool mise.toml declares has a lock entry", () => {
    it("returns without throwing", () => {
      const text = lockfile({ [TASK]: [entry("3.54.0")] });

      expect(() => {
        checkMiseLock(text, PLATFORMS, config({ [TASK]: "3" }));
      }).not.toThrow();
    });
  });

  describe("when given only some platforms", () => {
    it("ignores a gap on a platform it was not given", () => {
      const text = lockfile({ [TASK]: [entry("3.54.0", { "windows-x64": null })] });

      expect(() => {
        checkMiseLock(text, ["macos-arm64", "linux-x64"], NO_TOOLS);
      }).not.toThrow();
    });

    it.each([
      { list: "no platform", platforms: [] },
      { list: "an empty name", platforms: ["linux-x64", ""] },
    ])("throws when the list holds $list", ({ platforms }) => {
      const text = lockfile({ [TASK]: [entry("3.54.0")] });

      expect(() => {
        checkMiseLock(text, platforms, NO_TOOLS);
      }).toThrow(/platform/);
    });
  });

  describe("when an entry comes from the pypi backend", () => {
    const CFN_LINT = "pypi:cfn-lint";

    /** A pypi entry: no platform tables, and the uv lockfile mise records instead. */
    function pypiEntry(uv: Record<string, string>): Record<string, unknown> {
      return { version: "1.61.0", backend: CFN_LINT, uv };
    }

    it("returns without throwing when its uv lockfile has a digest", () => {
      const text = lockfile({
        [CFN_LINT]: [pypiEntry({ path: ".mise/locks/pypi-cfn-lint", digest: "sha256:abc" })],
      });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).not.toThrow();
    });

    it("throws naming the tool and version when its uv lockfile has no digest", () => {
      const text = lockfile({ [CFN_LINT]: [pypiEntry({ path: ".mise/locks/pypi-cfn-lint" })] });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(`${CFN_LINT}@1.61.0 without a uv lockfile`);
    });

    it("throws for a git source on a host other than GitHub", () => {
      const backend = "pypi:git+https://example.invalid/owner/tool.git";
      const text = lockfile({ [backend]: [{ version: "v1.0.0", backend }] });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(`${backend}@v1.0.0 without a uv lockfile`);
    });
  });

  describe("when a pypi entry installs from GitHub", () => {
    it.each(["pypi:owner/tool", "pypi:git+https://github.com/owner/tool.git"])(
      "returns without throwing for %s, which has no uv lockfile",
      (backend) => {
        const text = lockfile({ [backend]: [{ version: "v1.0.0", backend }] });

        expect(() => {
          checkMiseLock(text, PLATFORMS, NO_TOOLS);
        }).not.toThrow();
      },
    );
  });

  describe("when the lockfile has no tools table", () => {
    it.each([
      { shape: "missing", text: "lockfile_version = 3\n" },
      { shape: "an array", text: "lockfile_version = 3\ntools = []\n" },
    ])("throws naming tools when it is $shape", ({ text }) => {
      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(/tools/);
    });
  });

  describe("when a tool's entries are malformed", () => {
    it.each([
      { shape: "a table instead of an array", entries: entry("3.54.0") },
      { shape: "an entry with a numeric version", entries: [{ ...entry("3.54.0"), version: 3 }] },
    ])("throws naming the tool when they are $shape", ({ entries }) => {
      const text = lockfile({ [TASK]: entries });

      expect(() => {
        checkMiseLock(text, PLATFORMS, NO_TOOLS);
      }).toThrow(TASK);
    });
  });
});
