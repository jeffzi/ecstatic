/**
 * Drives a Vite plugin's build hooks by hand, as a Vite build calls them, or in a real dev server.
 */
import {
  createServer,
  normalizePath,
  resolveConfig,
  type Plugin,
  type PluginOption,
  type ServerOptions,
  type UserConfig,
  type ViteDevServer,
} from "vite";

import { projectPath } from "../optimizer/project.js";

/** A plugin started as a Vite build starts it, with the warnings it reported. */
export interface Host {
  /** The text of each warning, in the order reported. */
  readonly warnings: string[];
  /** Each warning as the plugin passed it to `this.warn`, in the order reported. */
  readonly logs: unknown[];
  /** Each path the plugin asked the build to watch. */
  readonly watched: string[];
  transform(code: string, id: string): Promise<unknown>;
  /** Starts the build's plugin hooks again, as a watch build does at each rebuild. */
  buildStart(): Promise<void>;
  /** Reports that the file `id` changed on disk, as a watch build's watcher does. */
  watchChange(id: string, event: "create" | "update" | "delete"): Promise<void>;
  close(): Promise<void>;
}

/** What one transform returned, with the warnings it reported. */
export interface Transformed {
  readonly result: unknown;
  readonly logs: readonly unknown[];
}

/** The id Vite gives the slash-separated `rel` of `dir`: absolute, with `/` separators. */
export function viteId(dir: string, rel: string): string {
  return normalizePath(projectPath(dir, rel));
}

/** The text of a warning a plugin reports through `this.warn`. */
function warningText(warning: unknown): string {
  if (typeof warning === "string") return warning;
  if (
    typeof warning === "object" &&
    warning !== null &&
    "message" in warning &&
    typeof warning.message === "string"
  ) {
    return warning.message;
  }
  return JSON.stringify(warning);
}

/** Calls `hook`, in the function or the object form Vite accepts, with `context` as `this`. */
async function callHook(hook: unknown, context: object, ...args: unknown[]): Promise<unknown> {
  const handler =
    typeof hook === "object" && hook !== null && "handler" in hook ? hook.handler : hook;
  if (typeof handler !== "function") return undefined;
  const result: unknown = await Reflect.apply(handler, context, args);
  return result;
}

/**
 * Resolves a Vite config rooted at `root` holding `plugin`, then starts the build's plugin hooks.
 *
 * @param root - The Vite root.
 * @param plugin - The plugin under test.
 * @param build - The config's build options.
 * @returns The started plugin, whose `close` ends the build.
 * @throws Error when the plugin's `buildStart` fails.
 */
export async function startPlugin(
  root: string,
  plugin: Plugin,
  build: UserConfig["build"] = {},
): Promise<Host> {
  const warnings: string[] = [];
  const logs: unknown[] = [];
  const watched: string[] = [];
  const context = {
    meta: { watchMode: false },
    // A build's environment, which every hook of a Vite plugin sees as `this.environment`.
    environment: { mode: "build" },
    warn: (warning: unknown): void => {
      warnings.push(warningText(warning));
      logs.push(warning);
    },
    error: (error: unknown): never => {
      throw error instanceof Error ? error : new Error(warningText(error));
    },
    addWatchFile: (path: string): void => {
      watched.push(path);
    },
  };
  await resolveConfig(
    { root, configFile: false, logLevel: "silent", plugins: [plugin], build },
    "build",
  );
  await callHook(plugin.buildStart, context);
  return {
    warnings,
    logs,
    watched,
    transform: (code, id) => callHook(plugin.transform, context, code, id),
    buildStart: async () => {
      await callHook(plugin.buildStart, context);
    },
    watchChange: async (id, event) => {
      await callHook(plugin.watchChange, context, id, { event });
    },
    close: async () => {
      await callHook(plugin.buildEnd, context);
      await callHook(plugin.closeBundle, context);
    },
  };
}

/** Transforms `code` as module `id` through `host` and returns the result with the warnings it reported. */
export async function transformCollecting(
  host: Host,
  code: string,
  id: string,
): Promise<Transformed> {
  const seen = host.logs.length;
  const result = await host.transform(code, id);
  return { result, logs: host.logs.slice(seen) };
}

/**
 * Starts a dev server without a port over the runtime project at `root`.
 *
 * @param root - The Vite root, whose modules import `ecstatic/internal` from its runtime sources.
 * @param plugins - The server's plugins.
 * @param serverOptions - Server options over the defaults.
 * @returns The started server.
 */
export async function startServer(
  root: string,
  plugins: PluginOption[],
  serverOptions: ServerOptions = {},
): Promise<ViteDevServer> {
  return await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    resolve: { alias: { "ecstatic/internal": projectPath(root, "src/ecstatic/internal.ts") } },
    server: { middlewareMode: true, ws: false, ...serverOptions },
    plugins,
  });
}
