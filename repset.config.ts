import { defineConfig } from "repset";

export default defineConfig({
  include: [".bench/plain/benchmarks/*.bench.js"],
  runtimes: ["node", "bun", "chromium"],
});
