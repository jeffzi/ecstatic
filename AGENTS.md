# ecstatic

Archetype-based ECS in TypeScript.

## Design docs — read before designing or implementing anything

- `docs/pillars.md` — the design pillars; most "missing" features are deliberate rejections recorded
  there. `docs/events.md`, `docs/cookbook.md`, `docs/design/` elaborate.

## Migration context

This project is a ground-up TypeScript port of **ecstatic**, a TypeScript→Lua ECS (same design
lineage, different runtime premises — V8 instead of Lua interpreters). `docs/` is standalone by
design — never add references to Lua, TSTL, or "the port" there.

## Module layout

A line-count check caps a file's code lines and a function's: `max-lines` and
`max-lines-per-function` in `.oxlintrc.json`, with a higher file cap for tests. Blank lines and
comments, TSDoc included, are not code lines. The cap marks a file that holds more than one concern;
it is not a budget.

Before adding, moving, splitting or folding a module, or creating, removing or renaming a directory,
load `Skill(organize-code)`: its rules decide where code lives. This project's own layout facts (its
entry files, what each top-level directory holds and may import) belong under `## Project layout`,
never here.

## Project layout

- `src/ecstatic/` — the runtime, the package's main entry.
- `src/plugin/` — the Vite plugin, which runs the build-time optimizer.
- `src/plugin/optimizer/` — the optimizer pipeline: analysis (`analysis/`) reports each call site as
  facts, `fold.ts` folds a literal filter against the storage's shape, `plan.ts` decides what to do
  with each site, and `emit/` splices in the rewritten loops.
  `tests/unit/optimizer/boundary.test.ts` enforces four boundary rules:
  - Only `src/plugin/optimizer/compiler.ts` makes calls that reach the TypeScript compiler process.
  - `facts.ts`, `fold.ts`, and `plan.ts` import nothing from `typescript`.
  - `emit/` imports nothing from `analysis/`.
  - `syntax.ts`, which `emit/` and `analysis/` share, imports nothing from `emit/`.

## Commands

`Taskfile.yml` is the only entry point (`task --list`); the git hooks only call tasks.

- `task install` — install the pinned tools, the npm dependencies and the git hooks
- `task update-mise-lock` — write the exact version of every tool in `mise.toml` to `mise.lock`,
  with a checksum for each platform `Taskfile.yml` lists, taking no release younger than 3 days.
  `gymrat`, built from its GitHub tag, gets a version but no checksum. Arguments after `--` go to
  `mise lock`; `--bump` raises the versions within their ranges.
- `task test` — run the tests with coverage; coverage thresholds fail the run. Arguments after `--`
  go to Vitest, which then runs without coverage.
- `task check` — every check; run before committing. Fixing steps rewrite files in place. The
  quality step reruns the tests with coverage when the report is missing or older than its inputs,
  so `task check` right after `task test` skips that run. `ONLY=<names>` runs some steps; files
  after `--` narrow them. Security candidates never fail the run: verify each before reporting it.
- `task fix` — auto-fix, then delete unused exports, dependencies and enum members. Review the diff.
- `task build` — compile `src/` to `dist/`
- `task check-package` — pack the package, install it in an empty app and import every entry. CI
  runs it.

## Project commands

Package manager is **npm** (`package-lock.json`).

- `task test` covers the `types`, `unit`, `unit-optimized`, `unit-ndebug`, `integration`, and
  `integration-ndebug` projects. Untested `src/` files count against the thresholds.
- `task test -- --project integration -u` — regenerate the fixture golden files after an intended
  change to the optimizer's output
- `task test -- --project types` — type-only tests (`tests/types/*.test-d.ts`)
- `task build` compiles the runtime (`src/ecstatic/`) to `dist/` with `tsconfig.build.json`, then
  the plugin (`src/plugin/`) to `dist/plugin/` with `tsconfig.build-plugin.json`
- `task examples` — build, then run each `examples/*.ts`
- `task check` also type-checks the tests, examples and benchmarks, writes the version in
  `package.json` to `src/ecstatic/version.ts`, and runs the allocation gate
  (`benchmarks/alloc/gate.ts` against `benchmarks/alloc/budgets.ts`)
- `task bench` — compile the benchmark suites into `.bench/plain/`, then time them with repset on
  Node, Bun and Chromium; flags after `--` pass through (`--runtime node`, `--filter <regex>`)
- `task bench-optimized` — the same over the optimizer's compile in `.bench/optimized/`
- `task check-mutation` — mutation-test `src/plugin/optimizer/analysis/hazard.ts` with StrykerJS; it
  exits non-zero below the `break` threshold in `stryker.config.ts`. Slow, and not part of
  `task check`, the hooks or CI.

## Tools (mise)

`mise.toml` holds tool ranges; `mise.lock` pins exact versions and checksums. To change a range,
edit `mise.toml`, run `task update-mise-lock`, and commit both.

When `mise` is missing, ask the person to run `./bootstrap.sh` and never run it yourself: it
installs or upgrades mise, edits their shell profile, then runs `task install`.

## Git hygiene

- Never run `git commit --no-verify`, `git commit -n`, or anything else that skips the lefthook
  hooks — the hooks are the gate, not an obstacle.
- Fix a failing check at its source. Never weaken a test to make it pass; never widen a lint ignore
  to silence a real finding. A test whose assertion is right but whose input is wrong (a sample
  value that collides with a fixture, a typo, a bad import) is a test bug: fix the input and say so
  in one line.

## Linter and type-checker configuration

Treat lint and type-check config as fixed. Never add to an ignore list, disable a rule, lower a
severity, or exclude a file to get a check passing — fix the code instead. A suppression is
warranted only when the finding is a genuine false positive or the rule cannot apply (e.g. a
generated file, a documented upstream bug); then suppress at the narrowest scope — an inline
directive with a reason — not in the shared config. When the same inline directive keeps recurring
for the same rule, that is a signal the rule may deserve a config-level ignore — propose it to the
user and wait for explicit approval; never promote a suppression into config on your own.

## Doc comments

TSDoc. None is required on private functions, void functions with no parameters, or non-function
symbols. A one-line doc comment is complete on its own — no `@param`, `@returns`, or `@throws` tags
— when the signature says the rest. When a function needs more than one line (a side effect, an
invariant, a precondition, what `undefined` means, or behavior the name does not convey), use a
multi-line doc comment with tags: `@param` for every parameter, however obvious its name,
`@returns`, and `@throws` for every error thrown or propagated. Parameters, return values, and
errors are described only in their tags, never in prose. A function you edit gets its doc comment
brought to this shape even if you did not write it; deadlines and reviewer preference do not change
that. Tests: no doc comments on test cases, the title carries the intent; shared helpers get a
one-line summary.

## Spelling (cspell)

Treat a cspell failure as a prompt to reword, not to grow the dictionary. Prefer plain words in
prose and identifiers. A word earns a `cspell.json` entry only when it comes from outside the
project and cannot be renamed — command names, API identifiers, file formats, proper nouns, domain
vocabulary (e.g. `taskkill`, `unref`, `tsbuildinfo`). In tests, never invent gibberish that needs a
suppression — any real word works for an unknown command, a bogus flag, or filler data, so pick one
(`banana`, not an invented pseudo-word). `// cspell:disable-line` is reserved for fixtures where the
gibberish itself is the behavior under test, never a dictionary entry.
