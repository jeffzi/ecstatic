import { join } from "node:path";

import { getTouchingPropertyName, type Node, SyntaxKind } from "typescript/ast";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  isAccessorSymbol,
  isAnonymousObjectSymbol,
  symbolName,
} from "../../../src/plugin/optimizer/analysis/checker-fields.js";
import {
  declarationFileNames,
  declarationsOf,
  isGlobalValue,
  propertyOfType,
  refersToArguments,
  resolveSymbol,
  typeOfSymbol,
  typeSymbol,
} from "../../../src/plugin/optimizer/compiler.js";
import type { ProjectView, Session } from "../../../src/plugin/optimizer/session.js";
import { appTsconfig, closeProject, openProject, SPAWN_TIMEOUT_MS } from "./project.js";

const SCHEMA = `export interface Velocity { dx: number; dy: number }
`;

const USES = `import type { Velocity } from "./schema.js";
export declare const v: Velocity;
const local = { y: 1 };
export const fromLocal = local;
const visit = 1;
export const shorthand = { visit };
export function readsArguments(): number { return arguments.length; }
export const holder = { arguments: 1 };
export const readsProperty = holder.arguments;
class Box { get size(): number { return 1; } count = 0; }
export declare const box: Box;
export const literal = { size: 1 };
export declare const shape: { w: number };
export const unresolved = missing;
export declare const mapped: { [K in keyof typeof literal]: string };
`;

const GLOBALS = `export const usesMath = Math.max;
`;

const SHADOWS = `const Math = { max: 1 };
export const localMath = Math.max;
`;

let root = "";
let session: Session;
let view: ProjectView;

beforeAll(async () => {
  ({ root, session, view } = await openProject({
    "tsconfig.json": appTsconfig({ lib: ["es2024"] }),
    "app/schema.ts": SCHEMA,
    "app/uses.ts": USES,
    "app/globals.ts": GLOBALS,
    "app/shadows.ts": SHADOWS,
  }));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/** The absolute path of the project file `app/<name>`. */
function appFile(name: string): string {
  return join(root, "app", name);
}

/**
 * The identifier `word` inside the first occurrence of `text` in `app/<name>`.
 *
 * @param name - File name under `app/`.
 * @param text - Text whose first occurrence locates the identifier.
 * @param word - The identifier within `text`; defaults to `text`, for a `text` that is one
 *   identifier.
 * @returns The identifier node.
 * @throws When `text` is not in the file, or the file is not part of the program.
 */
async function identifierIn(name: string, text: string, word = text): Promise<Node> {
  const source = await view.sourceFile(appFile(name));
  const start = source.text.indexOf(text);
  if (start < 0) throw new Error(`${text} is not in ${name}`);
  return getTouchingPropertyName(source, start + text.indexOf(word));
}

/** The symbol the identifier `word` inside `text` of `app/<name>` resolves to. */
async function symbolIn(name: string, text: string, word: string) {
  const symbol = await resolveSymbol(view.checker, await identifierIn(name, text, word));
  if (symbol === undefined) throw new Error(`${word} in ${text} resolves to no symbol`);
  return symbol;
}

/** The type of the value the identifier `word` inside `text` of `app/<name>` declares or reads. */
async function typeIn(name: string, text: string, word: string) {
  return await typeOfSymbol(view.checker, await symbolIn(name, text, word));
}

/** The type of the value `uses.ts` declares as `const <name>`. */
function constType(name: string) {
  return typeIn("uses.ts", `const ${name}`, name);
}

describe("resolveSymbol", () => {
  it("follows an import to the declaring symbol", async () => {
    const symbol = await symbolIn("uses.ts", "v: Velocity", "Velocity");

    expect(symbolName(symbol)).toBe("Velocity");
    expect(await declarationFileNames(symbol)).toStrictEqual([appFile("schema.ts")]);
  });

  it("returns a local binding as declared", async () => {
    const symbol = await symbolIn("uses.ts", "fromLocal = local", "local");

    expect(symbolName(symbol)).toBe("local");
    expect(await declarationFileNames(symbol)).toStrictEqual([appFile("uses.ts")]);
  });

  it("reads the variable behind a shorthand property", async () => {
    const declared = await symbolIn("uses.ts", "const visit", "visit");

    const read = await symbolIn("uses.ts", "{ visit }", "visit");

    expect(read).toBe(declared);
  });

  it("returns undefined for a name that refers to nothing", async () => {
    const name = await identifierIn("uses.ts", "= missing", "missing");

    const symbol = await resolveSymbol(view.checker, name);

    expect(symbol).toBeUndefined();
  });
});

describe("refersToArguments", () => {
  it.each([
    { reference: "a function's arguments object", text: "return arguments", expected: true },
    { reference: "a property named arguments", text: "holder.arguments", expected: false },
  ])("is $expected for $reference", async ({ text, expected }) => {
    const name = await identifierIn("uses.ts", text, "arguments");

    const actual = await refersToArguments(view.checker, name);

    expect(actual).toBe(expected);
  });
});

describe("declarationsOf", () => {
  it("returns the declaration a property mapped over a type's keys comes from", async () => {
    const property = await propertyOfType(view.checker, await constType("mapped"), "size");
    if (property === undefined) throw new Error("mapped has no property size");

    const declarations = await declarationsOf(property);

    expect(
      declarations.map((declaration) => ({ kind: declaration.kind, text: declaration.getText() })),
    ).toStrictEqual([{ kind: SyntaxKind.PropertyAssignment, text: "size: 1" }]);
  });
});

describe("declarationFileNames", () => {
  it("lists none for no symbol", async () => {
    const names = await declarationFileNames(undefined);

    expect(names).toStrictEqual([]);
  });
});

describe("isAccessorSymbol", () => {
  it.each([
    { name: "size", expected: true },
    { name: "count", expected: false },
  ])("is $expected for property $name", async ({ name, expected }) => {
    const type = await constType("box");
    const property = await propertyOfType(view.checker, type, name);

    const actual = isAccessorSymbol(property);

    expect(actual).toBe(expected);
  });

  it("is false for no symbol", () => {
    expect(isAccessorSymbol(undefined)).toBe(false);
  });
});

describe("isAnonymousObjectSymbol", () => {
  it.each([
    { value: "literal", expected: true },
    { value: "shape", expected: true },
    { value: "box", expected: false },
  ])("is $expected for the type of $value", async ({ value, expected }) => {
    const symbol = await typeSymbol(await constType(value));

    const actual = isAnonymousObjectSymbol(symbol);

    expect(actual).toBe(expected);
  });

  it("is true for no symbol", () => {
    expect(isAnonymousObjectSymbol(undefined)).toBe(true);
  });
});

describe("isGlobalValue", () => {
  it.each([
    { reference: "the global Math", file: "globals.ts", name: "Math", expected: true },
    { reference: "a local Math", file: "shadows.ts", name: "Math", expected: false },
    {
      reference: "an identifier with another name",
      file: "globals.ts",
      name: "undefined",
      expected: false,
    },
  ])("is $expected for $reference", async ({ file, name, expected }) => {
    const expr = await identifierIn(file, "= Math", "Math");

    const actual = await isGlobalValue(view.checker, expr, name);

    expect(actual).toBe(expected);
  });
});
interface FakeInput {
  write?: (...args: unknown[]) => boolean;
}

interface FakeClient {
  connect?: () => Promise<void>;
  connection?: {
    onClose?: () => void;
    dispose?: () => void;
    sendRequest?: (method: string, params: unknown) => Promise<unknown>;
  };
  process?: {
    kill?: (signal: string) => boolean;
    once?: (event: string, listener: () => void) => void;
    stdin?: FakeInput;
  };
  apiRequest?: (method: string, params: unknown) => Promise<undefined>;
  close?: () => Promise<void>;
}

interface FakeApiMembers {
  client?: FakeClient;
}

/**
 * Imports `compiler.ts` against a fake `API` whose internals are complete except what `customize`
 * removes or replaces. Like the real one, the fake's `close` releases a remote object through the
 * client before closing it.
 */
async function importWithFakeApi(customize: (members: FakeApiMembers) => void): Promise<{
  compiler: typeof import("../../../src/plugin/optimizer/compiler.js");
  created: { close: ReturnType<typeof vi.fn> }[];
}> {
  const created: { close: ReturnType<typeof vi.fn> }[] = [];
  vi.resetModules();
  vi.doMock("typescript/async", async (importOriginal) => ({
    ...(await importOriginal<typeof import("typescript/async")>()),
    API: class {
      readonly client: FakeClient | undefined;

      readonly close = vi.fn(async () => {
        await this.client?.apiRequest?.("release", "snapshot");
        if (this.client?.close === undefined) {
          throw new TypeError("Cannot read properties of undefined (reading 'close')");
        }
        await this.client.close();
      });

      constructor() {
        const members: FakeApiMembers = {
          client: {
            connect: async () => {},
            connection: {
              onClose: () => {},
              dispose: () => {},
              sendRequest: async () => undefined,
            },
            process: { kill: () => true, once: () => {}, stdin: { write: () => true } },
            apiRequest: async () => undefined,
            close: async () => {},
          },
        };
        customize(members);
        this.client = members.client;
        created.push(this);
      }
    },
  }));
  onTestFinished(() => {
    vi.doUnmock("typescript/async");
    vi.resetModules();
  });
  const compiler = await import("../../../src/plugin/optimizer/compiler.js");
  return { compiler, created };
}

describe("startCompiler", () => {
  describe("when the compiler API lacks an internal member", () => {
    it.each<{ member: string; strip: (members: FakeApiMembers) => void }>([
      { member: "client.close", strip: (m) => delete m.client?.close },
      { member: "client.connection", strip: (m) => delete m.client?.connection },
    ])("rejects naming $member", async ({ member, strip }) => {
      const {
        compiler: { startCompiler },
      } = await importWithFakeApi(strip);

      const starting = startCompiler(undefined);

      await expect(starting).rejects.toThrow(
        `the compiler API no longer holds the ${member} this optimizer relies on`,
      );
    });

    it("closes the API it created even when that close fails", async () => {
      const {
        compiler: { startCompiler },
        created,
      } = await importWithFakeApi((m) => delete m.client?.close);

      await startCompiler(undefined).catch(() => {});

      expect(created).toHaveLength(1);
      expect(created[0]?.close).toHaveBeenCalledOnce();
    });
  });

  it("turns a failed write to the process input into the process's exit", async () => {
    const kill = vi.fn((_signal: string) => true);
    const dispose = vi.fn();
    const written = vi.fn();
    let stdin: FakeInput | undefined;
    const {
      compiler: { startCompiler },
    } = await importWithFakeApi((m) => {
      stdin = {
        write: (...args: unknown[]) => {
          const callback = args.at(-1);
          if (typeof callback === "function") callback(new Error("write EPIPE"));
          return false;
        },
      };
      m.client = {
        ...m.client,
        connection: { ...m.client?.connection, dispose },
        process: { kill, once: () => {}, stdin },
      };
    });
    const compiler = await startCompiler(undefined);

    stdin?.write?.("request", written);

    expect(written).toHaveBeenCalledExactlyOnceWith();
    expect(kill).toHaveBeenCalled();
    expect(dispose).toHaveBeenCalled();
    expect(compiler.exited).toBe(true);
  });
});

describe("a request the compiler has not answered", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts a compiler that answers a request when `answers` says, and receives wake-ups in `wake`. */
  async function startWithAnswers(
    answers: Readonly<Record<string, Promise<undefined>>>,
    wake: () => Promise<unknown>,
  ) {
    let client: FakeClient | undefined;
    const {
      compiler: { closeCompiler, startCompiler },
    } = await importWithFakeApi((m) => {
      let exit = (): void => {};
      client = {
        ...m.client,
        connection: { ...m.client?.connection, sendRequest: wake },
        process: {
          kill: () => true,
          once: (_event, listener) => {
            exit = listener;
          },
          stdin: { write: () => true },
        },
        apiRequest: async (method) => {
          await answers[method];
          return undefined;
        },
        close: async () => {
          exit();
        },
      };
      m.client = client;
    });
    const compiler = await startCompiler(undefined);
    vi.useFakeTimers();
    const request = async (method: string): Promise<void> => {
      await client?.apiRequest?.(method, null);
    };
    return { closeCompiler, compiler, request };
  }

  it("wakes the process again while an earlier wake-up is unanswered", async () => {
    const answer = Promise.withResolvers<undefined>();
    const wake = vi.fn(() => {
      if (wake.mock.calls.length === 2) answer.resolve(undefined);
      return new Promise<unknown>(() => {});
    });
    const { request } = await startWithAnswers({ update: answer.promise }, wake);
    const answered = vi.fn();
    void request("update").then(answered);

    await vi.advanceTimersByTimeAsync(200);

    expect(answered).toHaveBeenCalledOnce();
  });

  it("wakes the process for a request that outlasts another", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { request } = await startWithAnswers(
      { release: Promise.resolve(undefined), update: answer.promise },
      async () => {
        answer.resolve(undefined);
      },
    );
    const answered = vi.fn();
    void request("update").then(answered);
    await request("release");

    await vi.advanceTimersByTimeAsync(100);

    expect(answered).toHaveBeenCalledOnce();
  });

  it("leaves the process alone once every request is answered", async () => {
    const wake = vi.fn(async () => undefined);
    const { request } = await startWithAnswers({ update: Promise.resolve(undefined) }, wake);
    await request("update");

    await vi.advanceTimersByTimeAsync(1_000);

    expect(wake).not.toHaveBeenCalled();
  });

  it("keeps waking the process after a wake-up fails to send", async () => {
    const answer = Promise.withResolvers<undefined>();
    const wake = vi.fn((): Promise<unknown> => {
      if (wake.mock.calls.length === 1) throw new Error("Connection is closed.");
      answer.resolve(undefined);
      return Promise.resolve();
    });
    const { request } = await startWithAnswers({ update: answer.promise }, wake);
    const answered = vi.fn();
    void request("update").then(answered);

    await vi.advanceTimersByTimeAsync(200);

    expect(answered).toHaveBeenCalledOnce();
  });

  it("does not hold the close for an unanswered wake-up", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { closeCompiler, compiler, request } = await startWithAnswers(
      { update: answer.promise },
      () => {
        answer.resolve(undefined);
        return new Promise<unknown>(() => {});
      },
    );
    const answered = request("update");
    await vi.advanceTimersByTimeAsync(100);
    await answered;

    await closeCompiler(compiler, 60_000);

    expect(compiler.exited).toBe(true);
  });
});

describe("closeCompiler", () => {
  it("sends no request to the process while closing", async () => {
    const apiRequest = vi.fn(async (_method: string, _params: unknown) => undefined);
    let exit = (): void => {};
    const {
      compiler: { closeCompiler, startCompiler },
    } = await importWithFakeApi((m) => {
      m.client = {
        ...m.client,
        apiRequest,
        process: {
          kill: () => true,
          once: (_event, listener) => {
            exit = listener;
          },
          stdin: { write: () => true },
        },
        close: async () => {
          exit();
        },
      };
    });
    const compiler = await startCompiler(undefined);

    await closeCompiler(compiler, 60_000);

    expect(apiRequest).not.toHaveBeenCalled();
  });

  describe("process shutdown", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Starts a compiler whose client closes with `close` and whose process exits once killed. */
    async function startWithClose(close: (exit: () => void) => Promise<void>) {
      let exit = (): void => {};
      const kill = vi.fn((_signal: string) => {
        exit();
        return true;
      });
      const {
        compiler: { closeCompiler, startCompiler },
      } = await importWithFakeApi((m) => {
        m.client = {
          ...m.client,
          process: {
            kill,
            once: (_event, listener) => {
              exit = listener;
            },
            stdin: { write: () => true },
          },
          close: () => close(exit),
        };
      });
      const compiler = await startCompiler(undefined);
      vi.useFakeTimers();
      return { closeCompiler, compiler, kill };
    }

    it("kills the process when the close fails", async () => {
      const { closeCompiler, compiler } = await startWithClose(async () => {
        throw new Error("close refused");
      });

      await closeCompiler(compiler, 60_000).catch(() => {});

      expect(compiler.exited).toBe(true);
    });

    it("rejects with the close failure", async () => {
      const { closeCompiler, compiler } = await startWithClose(async () => {
        throw new Error("close refused");
      });

      const closing = closeCompiler(compiler, 60_000);

      await expect(closing).rejects.toThrow("close refused");
    });

    it("kills nothing when the close finishes before the deadline", async () => {
      const { closeCompiler, compiler, kill } = await startWithClose(async (exit) => {
        exit();
      });

      await closeCompiler(compiler, 60_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(kill).not.toHaveBeenCalled();
    });

    it("kills the process when the close hangs past the deadline", async () => {
      const { closeCompiler, compiler } = await startWithClose(() => new Promise<void>(() => {}));
      void closeCompiler(compiler, 1_000).catch(() => {});

      await vi.advanceTimersByTimeAsync(1_000);

      expect(compiler.exited).toBe(true);
    });
  });
});
