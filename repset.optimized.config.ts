import { defineConfig } from "repset";

export default defineConfig({
  include: [".bench/optimized/benchmarks/*.bench.js"],
  runtimes: ["node", "bun", "chromium"],
});
