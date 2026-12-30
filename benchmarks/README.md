# Benchmarks

Regression-detection benchmarks for ecstatic, run by the `repset` package. repset times every
benchmark in a process of its own and prints a table, and it can write a JSON report. This directory
holds what is ecstatic's: the suites (`*.bench.ts`), the world builders in `helpers.ts`, the
compiles in `compile.ts`, the `BENCH_GENERATION` switch, and the allocation gate in `alloc/`.

repset is not on npm yet, so `package.json` takes it from a repset checkout beside this repository
(`../repset`): clone it there and build it with `task build` before `npm install`. A change in that
checkout reaches the benchmarks after the next build. CI clones repset's `main` branch there.

The [reference group](../docs/benchmarks/specifications/reference.md) holds hand-inlined twins of
two iteration benchmarks, `throughput` and `frame`. Each twin runs the column loop a build-time
optimizer would emit for its `each()` call, which sets a speed ceiling for that benchmark. The
reference group is not a regression target.

For what each benchmark measures and why, see [`docs/benchmarks/`](../docs/benchmarks/README.md).
This file covers running the suite, choosing a runtime, and passing the allocation gate.

## Running

Build the package, then run the suite:

```bash
task build
task bench                                          # every benchmark, Node, Bun and Chromium
task bench -- --runtime node --filter '^iteration/'  # one group, Node only
task bench -- --runtime bun,chromium --filter soa   # two runtimes
task bench -- --once                                # run each benchmark once, untimed
task bench -- -o report.json                        # also write the JSON report
```

`task bench` compiles the suites into `.bench/plain/` (gitignored), then runs repset over the
compiled files with `repset.config.ts`. Flags after `--` go to repset:

- `--runtime <list>` picks the runtimes, comma-separated, from `node`, `bun` and `chromium`. The
  config names all three.
- `--filter <regex>` runs the benchmarks whose id matches the regular expression. An id is
  `<group>/<benchmark>`, such as `iteration/throughput`.
- `--once` runs each selected benchmark once on each runtime, without timing, to check that it
  works.
- `-o <file>` writes the JSON report to `<file>`. `-o -` writes it to stdout and the table to
  stderr.

Each figure is a time per call. repset settles how many calls each sample spans while it warms a
benchmark up, so a change in that count can move a reading even when the body's cost is unchanged.
Set `REPSET_CALLS_PER_SAMPLE=<n>` to fix one count for every benchmark of a run.
[Timing lifecycle](../docs/benchmarks/rationale.md#conventions) states what repset times and which
lifecycle each kind of benchmark uses.

The compiled suites import `"ecstatic"`, which resolves through the package's own `exports` map to
`dist/`. Both the suite and the allocation gate measure the last build, so build before a run.

### Optimized run

`task bench-optimized` times the suite as the build-time optimizer compiles it. It takes the same
flags:

```bash
task build
task bench-optimized -- --runtime node --filter '^iteration/'
```

The optimized compile rewrites every benchmark source through the optimizer in strict mode and
writes the JavaScript into `.bench/optimized/`. repset then runs those files with
`repset.optimized.config.ts`. The ids are the plain run's ids, so keep plain and optimized reports
apart by file name.

An `each()` call over one storage that the optimizer does not rewrite fails the compile, so an
optimized run never times the runtime `each()` by accident. An `each()` over a list of storages,
`each([a, b], …)`, may stay a runtime call without failing it. A TypeScript error, any optimizer
diagnostic, or an output file that cannot be written also fails the compile. The compile then exits
1 with the cause on stderr, and no repset run starts.

Other calls can stay runtime calls without an error. A `query()` is compiled only when its target is
a literal over module-level components, so the `query/*_const` and `query/*_local` benchmarks time
the runtime `query()`. `spawn` always stays a runtime call, and so does a `get` or `set` outside an
`each()` callback. Inside one, a `get` that takes the storage stays a runtime call too, so
`in-loop/get_required` and `in-loop/get_optional` time the runtime `get` within a rewritten loop.

Both compiles write each file at its path from the repository root, inside the package and outside
`node_modules`. That keeps the compiled `import "ecstatic"` resolving to `dist/`. No timed process
loads TypeScript.

### World generation

Set `BENCH_GENERATION=<n>` to measure worlds whose tracked entity ids sit at generation `n`. The
world builder recycles the tracked slots until every tracked id is at that generation, and it leaves
`DEFAULT_N` free slots on the freelist, so benchmarks that spawn draw recycled slots too. Background
entities stay at generation 1. Unset, every id is at generation 1 and the freelist is empty.

The accepted range is 1 to 1023. A slot has 1,023 generations, so a larger value would wrap and
measure a lower generation than the one asked for. The compile reads the variable and writes the
generation into the compiled suites, so it applies to every runtime; set it on the `task bench`
command. A value that is not an integer in that range fails the compile with exit status 1 before it
writes anything, and no repset run starts.

### One process per benchmark

repset times each benchmark in a fresh process, one at a time. Sharing one process makes a
benchmark's numbers depend on what ran before it: heap shape, JIT state, and accumulated garbage
collection pressure all carry over. Isolation makes one benchmark's number comparable to another's.

A benchmark's process loads its whole suite file, every other benchmark of the suite included, and
times only that benchmark. Code loaded in a process can move a reading even when none of it runs.
The [rationale](../docs/benchmarks/rationale.md#conventions) gives the measured cases.

### Choosing a runtime

ecstatic targets browsers and Android WebViews (Chromium) and iOS (WebKit, through JavaScriptCore).
Node, Bun and Chromium are the runtimes the suite runs on:

- **Node** runs repset itself; no install beyond the package's.
- **Bun** stands in for JavaScriptCore. Install it separately ([bun.sh](https://bun.sh)); repset
  runs the first `bun` on `PATH`.
- **Chromium** runs each benchmark in a headless Chromium page. Install the headless shell of the
  Chromium build that repset's `playwright-core` pins, with the version `npm ls playwright-core`
  prints:

  ```bash
  npx playwright-core@<version> install chromium-headless-shell
  ```

Treat Bun numbers as indicative rather than exact for iOS. Bun embeds JavaScriptCore, but
WKWebView's JavaScriptCore differs in version, JIT tiering policy, and memory limits. Node and Bun
are proxies; Chromium is a target.

## Allocation gate

The timing suite reports time only. The allocation gate, `alloc/gate.ts`, checks memory. It is a
pass/fail script that `task check ONLY=alloc` runs, and `task check` includes it:

```bash
task check ONLY=alloc
```

The command builds the package, compiles the plain suites, then runs the gate. The gate runs repset
on Node with `--measure memory` over `alloc/ops.bench.ts`, whose cases are named `alloc/<op>`.
repset reports the heap bytes one call allocates. Each call runs its operation `DEFAULT_N` times, or
once over `DEFAULT_N` entities, so the gate divides by `DEFAULT_N` and reports bytes per operation.
Every body leaves its world in the state its next call starts from: it despawns what it spawns,
disables what it enables, unlinks what it links, and writes the same values on every call.

`alloc/budgets.ts` holds the budget table (`ALLOC_BUDGETS`, bytes per operation) and the tolerance
(`EPSILON_BYTES`). The comparison is two-sided. An operation over its budget is a regression, and
one measurably under its budget is slack. The gate fails on both; the fix for slack is to lower the
budget in the same commit. Budgets ratchet down only: never raise one to silence a failure. An
operation repset failed to measure, or one with no budget, also fails the gate.
