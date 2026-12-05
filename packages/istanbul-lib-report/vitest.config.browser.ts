import { playwright } from "@vitest/browser-playwright";
import { defineProject } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import pkg from "./package.json" with { type: "json" };

type SingleFileFixture = typeof import("./test/reports/html/single-file-fixture");

/** renders the single-file report of the fixture in Node, see `test/browser/commands.d.ts` */
const renderSingleFileReport: BrowserCommand<
  Parameters<SingleFileFixture["renderSingleFileReport"]>
> = async ({ project }, options) => {
  const fixture = await project.import<SingleFileFixture>(
    `${import.meta.dirname}/test/reports/html/single-file-fixture.ts`,
  );
  return fixture.renderSingleFileReport(options);
};

export default defineProject({
  test: {
    name: { label: `${pkg.name} (browser)`, color: "magenta" },
    include: ["test/browser/**/*.test.{ts,tsx}"],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({
        launchOptions: process.env.GITHUB_ACTIONS ? { channel: "chrome" } : {},
      }),
      instances: [{ browser: "chromium" }],
      commands: { renderSingleFileReport },
    },
  },
});
