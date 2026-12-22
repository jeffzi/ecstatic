import { defineConfig } from "repset";

export default defineConfig({
  include: ["../../.bench/plain/benchmarks/alloc/*.bench.js"],
  runtimes: ["node"],
});
