import type { HtmlOptions } from "../../src/reports/html/index";

declare module "vitest/browser" {
  interface BrowserCommands {
    /** the single-file report of `test/reports/html/single-file-fixture.ts` */
    renderSingleFileReport: (options?: HtmlOptions) => Promise<string>;
  }
}
