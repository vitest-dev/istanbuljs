import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createCoverageMap } from "@vitest/istanbul-lib-coverage";
import type { FileCoverageData, Range } from "@vitest/istanbul-lib-coverage";

import Context from "../../../src/context";
import HtmlReport from "../../../src/reports/html/index";
import type { HtmlOptions } from "../../../src/reports/html/index";

const loc = (line: number, start: number, end: number): Range => ({
  start: { line, column: start },
  end: { line, column: end },
});

export const SOURCES: Record<string, string> = {
  "/project/src/covered.js": "export const covered = 1;\n",
  "/project/src/nested/uncovered.js": [
    "export function uncovered(a, b) {",
    "  return a && b;",
    "}",
    ...Array.from({ length: 80 }, (_, i) => `// filler ${i}`),
    "export const last = 2;",
  ].join("\n"),
  "/project/top file #1 %.js": "export const top = 1;\nexport const other = 2;\n",
};

/** a small project: one covered file, one uncovered file with MC/DC data, an awkward name */
export function singleFileCoverage(): Record<string, FileCoverageData> {
  return {
    "/project/src/covered.js": {
      path: "/project/src/covered.js",
      statementMap: { 0: loc(1, 0, 26) },
      fnMap: {},
      branchMap: {},
      s: { 0: 1 },
      f: {},
      b: {},
    },
    "/project/src/nested/uncovered.js": {
      path: "/project/src/nested/uncovered.js",
      statementMap: { 0: loc(2, 2, 16), 1: loc(84, 0, 22) },
      fnMap: {
        0: { name: "uncovered", decl: loc(1, 16, 25), loc: loc(1, 32, 3), line: 1 },
      },
      branchMap: {},
      s: { 0: 0, 1: 0 },
      f: { 0: 0 },
      b: {},
      decisionMap: {
        0: {
          loc: loc(2, 9, 15),
          conditions: [loc(2, 9, 10), loc(2, 14, 15)],
          vectors: ["F-", "TF", "TT"],
        },
      },
      d: { 0: [0, 0, 0] },
    },
    "/project/top file #1 %.js": {
      path: "/project/top file #1 %.js",
      statementMap: { 0: loc(1, 0, 22), 1: loc(2, 0, 24) },
      fnMap: {},
      branchMap: {},
      s: { 0: 1, 1: 0 },
      f: {},
      b: {},
    },
  };
}

/** writes the single-file report of {@link singleFileCoverage}, returns its directory */
export function writeSingleFileReport(opts: HtmlOptions = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-single-file-"));
  const context = new Context({
    dir,
    coverageMap: createCoverageMap(singleFileCoverage()),
    sourceFinder: (filePath) => SOURCES[filePath],
  });

  new HtmlReport({ ...opts, singleFile: true }).execute(context);

  return dir;
}

/** the single-file report of {@link singleFileCoverage} */
export function renderSingleFileReport(opts: HtmlOptions = {}): string {
  const dir = writeSingleFileReport(opts);

  try {
    return fs.readFileSync(path.join(dir, "index.html"), "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
