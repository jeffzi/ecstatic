import type { World } from "ecstatic";

/**
 * A registered benchmark as a test drives it: a setup that builds a context holding its world, a
 * body over that context, a teardown that releases it, and whether repset runs setup before every
 * timed call.
 */
export interface Description {
  setup: () => { world: World };
  fn: (ctx: unknown) => unknown;
  teardown: (ctx: unknown) => void;
  setupPerCall?: unknown;
}

/** The benchmark each name registered through the captured `bench()`, in registration order. */
const registered = new Map<string, unknown>();

/**
 * Wraps repset so that a test reaches the benchmark each suite hands `bench()`.
 *
 * Registration is the boundary: the call still reaches the real `bench()`, which rejects a
 * benchmark it does not know how to time.
 *
 * @param actual - The real repset module.
 * @returns The module, its `bench` recording each benchmark under its name before passing it on.
 */
export function capturingRepset(actual: typeof import("repset")): typeof import("repset") {
  return {
    ...actual,
    bench: (...args) => {
      const [name, benchmark] = args;
      registered.set(name, benchmark);
      actual.bench(...args);
    },
  };
}

/** Narrows a registered value to a setup, a body, and a teardown. */
function isDescription(value: unknown): value is Description {
  return (
    typeof value === "object" &&
    value !== null &&
    "setup" in value &&
    typeof value.setup === "function" &&
    "fn" in value &&
    typeof value.fn === "function" &&
    "teardown" in value &&
    typeof value.teardown === "function"
  );
}

/** Every registered benchmark name, in registration order. */
export function registeredNames(): string[] {
  return [...registered.keys()];
}

/** The description the benchmark registered as `name`. */
export function registeredDescription(name: string): Description {
  const description = registered.get(name);
  if (!isDescription(description)) {
    throw new Error(`no benchmark description registered as '${name}'`);
  }
  return description;
}
