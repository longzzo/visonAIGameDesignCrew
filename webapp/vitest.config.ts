import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    pool: "forks",
    maxWorkers: 3,
    setupFiles: ["./tests/isolate-temp.ts"],
    testTimeout: 10_000,
  },
});
