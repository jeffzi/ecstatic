import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/**
 * The commands of a Taskfile task that run through mise, in order, without the `mise exec` prefix.
 *
 * @param taskfile - Contents of a Taskfile.
 * @param task - The task's name.
 * @returns The commands, or an empty list when the task is absent or runs none.
 */
export function taskCommands(taskfile: string, task: string): string[] {
  const lines = taskfile.split(/\r?\n/u);
  const start = lines.indexOf(`  ${task}:`);
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}[^ #]/u.test(line));
  return rest
    .slice(0, end === -1 ? rest.length : end)
    .flatMap((line) => /^ +- "\{\{\.MISE\}\} (.+)"$/u.exec(line)?.[1] ?? []);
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
 * @throws Error when the `build` task compiles nothing, or a command of it is not
 *   `npx tsc -p <project>`.
 * @throws Error when the Taskfile cannot be read; the `readFileSync` system error passes through.
 */
export function buildProjects(root = ROOT): string[] {
  const taskfile = readFileSync(join(root, "Taskfile.yml"), "utf8");
  // The first command removes dist/ with node, not a compile.
  const commands = taskCommands(taskfile, "build").filter((line) => !line.startsWith("node "));
  if (commands.length === 0) throw new Error("Taskfile.yml has no build task");
  return projectsOf(commands);
}
