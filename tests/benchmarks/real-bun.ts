import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

/** `CI` values that mean "not a CI runner", compared lowercased. */
const NOT_CI: ReadonlySet<string> = new Set(["", "false", "0"]);

/** The browser build repset's `chromium` runtime launches, as Playwright's registry names it. */
const HEADLESS_SHELL = "chromium-headless-shell";

/** Whether a runtime's cases must run: the runtime is installed, or `ci` is set to anything but empty, `false`, or `0`. */
export function requiresRuntime(installed: boolean, ci: string | undefined): boolean {
  return installed || (ci !== undefined && !NOT_CI.has(ci.toLowerCase()));
}

/** Whether this machine must run the real-Bun cases: `bun --version` succeeds, or the `CI` environment variable marks a CI runner. */
export function realBunRequired(): boolean {
  return requiresRuntime(spawnSync("bun", ["--version"]).status === 0, process.env["CI"]);
}

/** The `key` property of `value`, or undefined when `value` is not an object. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * Calls the method `key` of `value` with `args`.
 *
 * @param value - The object holding the method.
 * @param key - The method's name.
 * @param args - The arguments to pass.
 * @returns What the method returns.
 * @throws Error when `value` has no method `key`, naming the method; an error the method throws
 *   passes through.
 */
function callMethod(value: unknown, key: string, ...args: unknown[]): unknown {
  const method = field(value, key);
  if (typeof method !== "function") {
    throw new Error(`Playwright's browser registry has no method ${key}`);
  }
  return Reflect.apply(method, value, args);
}

/**
 * Whether the Chromium headless shell build that repset's `chromium` runtime launches is installed.
 *
 * repset launches the build its own playwright-core pins, so the build is looked up in the registry
 * of that copy of playwright-core, resolved from repset rather than from this project.
 *
 * @returns Whether the build's executable exists.
 * @throws Error when repset or its playwright-core cannot be resolved, or Playwright's registry no
 *   longer names the build's executable path.
 */
function chromiumInstalled(): boolean {
  const requireFromProject = createRequire(import.meta.url);
  const requireFromRepset = createRequire(requireFromProject.resolve("repset"));
  const bundle: unknown = requireFromRepset("playwright-core/lib/coreBundle");
  const registry = field(field(bundle, "registry"), "registry");
  const executable = callMethod(registry, "findExecutable", HEADLESS_SHELL);
  const path = callMethod(executable, "executablePath");
  if (typeof path !== "string") {
    throw new Error(`Playwright's browser registry names no executable for ${HEADLESS_SHELL}`);
  }
  return existsSync(path);
}

/** Whether this machine must run the Chromium cases: repset's Chromium build is installed, or the `CI` environment variable marks a CI runner. */
export function chromiumRequired(): boolean {
  return requiresRuntime(chromiumInstalled(), process.env["CI"]);
}
