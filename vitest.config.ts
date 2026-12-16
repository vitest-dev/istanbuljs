import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      enabled: true,
      provider: "istanbul",
      include: ["packages/**/src/**/*.ts"],
    },
    projects: ["packages/*/vitest.config.*"],
  },
});
