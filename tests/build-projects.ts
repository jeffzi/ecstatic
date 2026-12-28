import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { packageBin } from "./package-bin.js";

const ROOT = join(import.meta.dirname, "..");

/** What the build and `npm pack` read beside the build's projects; `node_modules` is linked, not copied. */
const PACKAGE_INPUTS = ["package.json", ".gitignore", "tsconfig.json", "src"];

/** An item of a task's `cmds` list, whatever its form. */
const LIST_ITEM = /^ +- *(.*)$/u;

/** A command run through mise, written as one quoted string. */
const MISE_COMMAND = /^(["'])\{\{\.MISE\}\} (.+)\1$/u;

/** The command that removes `dist/` ahead of the compiles; a copy of the package has none. */
const REMOVE_DIST = /^node -e "fs\.rmSync\('dist', \{[^{}]*\}\)"$/u;

/**
 * The commands of the Taskfile's `build` task, in order, without the `mise exec` prefix.
 *
 * @param taskfile - Contents of a Taskfile.
 * @returns The commands, or an empty list when the task is absent or runs none.
 * @throws Error when an item is not a quoted command run through mise, naming the item.
 */
function buildCommands(taskfile: string): string[] {
  const lines = taskfile.split(/\r?\n/u);
  const start = lines.indexOf("  build:");
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}[^ #]/u.test(line));
  return rest
    .slice(0, end === -1 ? rest.length : end)
    .flatMap((line) => LIST_ITEM.exec(line)?.[1] ?? [])
    .map((item) => {
      const [, quote, command] = MISE_COMMAND.exec(item) ?? [];
      if (command === undefined) throw new Error(`the build task has an unknown item: ${item}`);
      return quote === "'" ? command.replaceAll("''", "'") : command;
    });
}

/**
 * The tsconfig each command of a build compiles, in command order.
 *
 * @param commands - The commands the build runs.
 * @returns Each project's path as its command names it.
 * @throws Error when a command is not `npx tsc -p <project>`, naming the command.
 */
export function projectsOf(commands: readonly string[]): string[] {
  return commands.map((command) => {
    const project = /^npx tsc -p (\S+)$/u.exec(command)?.[1];
    if (project === undefined) {
      throw new Error(`the build task runs ${command}, not a tsc project`);
    }
    return project;
  });
}

/**
 * The tsconfig each command of the Taskfile's `build` task compiles, in task order, so a test that
 * builds a copy of the package builds what `task build` builds.
 *
 * @param root - The directory holding the `Taskfile.yml` read; the repository root by default.
 * @returns Each project's path relative to `root`.
 * @throws Error when the `build` task compiles nothing, holds an item that is not a quoted command
 *   run through mise, or runs a command that is neither `npx tsc -p <project>` nor the removal of
 *   `dist/`.
 * @throws Error when the Taskfile cannot be read; the `readFileSync` system error passes through.
 */
export function buildProjects(root = ROOT): string[] {
  const taskfile = readFileSync(join(root, "Taskfile.yml"), "utf8");
  const commands = buildCommands(taskfile).filter((command) => !REMOVE_DIST.test(command));
  if (commands.length === 0) throw new Error("Taskfile.yml has no build task");
  return projectsOf(commands);
}

/**
 * Copies the package into `dir` and builds it there as `task build` does, so a test never touches
 * the repository's own `dist/`.
 *
 * @param dir - An existing empty directory.
 * @throws Error when a file cannot be copied, the build task cannot be read, or a compile fails.
 */
export function buildPackageCopy(dir: string): void {
  const projects = buildProjects();
  for (const input of [...PACKAGE_INPUTS, ...projects]) {
    cpSync(join(ROOT, input), join(dir, input), { recursive: true });
  }
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
  for (const project of projects) {
    execFileSync(process.execPath, [packageBin("typescript", "tsc"), "-p", project], {
      cwd: dir,
      stdio: "pipe",
    });
  }
}
