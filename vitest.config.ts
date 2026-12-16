import { defineConfig } from "vitest/config";

// Self-contained `coverage/html-single-file/index.html` that CI publishes as a pull request artifact.
// `singleFile` comes from this repository's `@vitest/istanbul-lib-report`, Vitest's types don't know it yet.
const singleFileHtml = { subdir: "html-single-file", singleFile: true };

export default defineConfig({
  test: {
    coverage: {
      enabled: true,
      provider: "istanbul",
      include: ["packages/**/src/**/*.ts"],
      reporter: [
        "text",
        "html",
        "clover",
        "json",
        ...(process.env.CI ? [["html", singleFileHtml] as ["html", object]] : []),
      ],
    },
    projects: ["packages/*/vitest.config.*"],
  },
});
