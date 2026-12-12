import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.e2e.ts"],
    testTimeout: 45000,
    hookTimeout: 20000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
