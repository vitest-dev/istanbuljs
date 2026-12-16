import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createCoverageMap } from "@vitest/istanbul-lib-coverage";
import type { CoverageMap, FileCoverageData, Range } from "@vitest/istanbul-lib-coverage";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createContext, FileWriter } from "../../src/index";
import type { Watermarks } from "../../src/index";
import HtmlReport from "../../src/reports/html/index";
import JsonSummaryReport from "../../src/reports/json-summary/index";
import JsonReport from "../../src/reports/json/index";
import LcovReport from "../../src/reports/lcov/index";
import LcovOnlyReport from "../../src/reports/lcovonly/index";
import TextLcovReport from "../../src/reports/text-lcov/index";
import TextSummaryReport from "../../src/reports/text-summary/index";
import TextReport from "../../src/reports/text/index";

const loc = (line: number, start: number, end: number): Range => ({
  start: { line, column: start },
  end: { line, column: end },
});

const SOURCES: Record<string, string> = {
  "/src/a.js": [
    "function canAccess(isOwner, isShared, isNotRevoked) {",
    "  return (isOwner || isShared) && isNotRevoked;",
    "}",
  ].join("\n"),
  "/src/b.js": "output = 1;",
  "/src/remapped.ts": ["const t = (a! || b!) &&", "  c!;"].join("\n"),
  "/src/touching.ts": "f(a && b!, b || <any>c);",
};

// `(isOwner || isShared) && isNotRevoked` evaluated as `FF-`, `FTT` and `T-F`: only
// `isShared` has an independence pair
const a = (): FileCoverageData => ({
  path: "/src/a.js",
  statementMap: { 0: loc(2, 2, 47) },
  fnMap: {},
  branchMap: {},
  s: { 0: 3 },
  f: {},
  b: {},
  decisionMap: {
    0: {
      loc: loc(2, 9, 46),
      conditions: [loc(2, 10, 17), loc(2, 21, 29), loc(2, 34, 46)],
      vectors: ["FF-", "FTF", "FTT", "T-F", "T-T"],
    },
  },
  d: { 0: [1, 0, 1, 1, 0] },
});

// `isNotRevoked` is ignored
const ignored = (): FileCoverageData => {
  const data = a();
  data.decisionMap![0].ignored = [2];
  return data;
};

// `(a! || b!) && c!` remapped through a source map that maps only the starts of tokens, so the
// conditions end at the next token
const remapped = (): FileCoverageData => ({
  path: "/src/remapped.ts",
  statementMap: {},
  fnMap: {},
  branchMap: {},
  s: {},
  f: {},
  b: {},
  decisionMap: {
    0: {
      loc: loc(1, 10, 22),
      conditions: [loc(1, 11, 17), loc(1, 17, Infinity), loc(2, 2, Infinity)],
      vectors: ["FF-", "FTF", "FTT", "T-F", "T-T"],
    },
  },
  d: { 0: [0, 0, 0, 0, 0] },
});

const AND = ["F-", "TF", "TT"];
const OR = ["FF", "FT", "T-"];

// `f(a && b!, b || <any>c)` remapped like `remapped`: the conditions of both decisions touch
const touching = (): FileCoverageData => ({
  path: "/src/touching.ts",
  statementMap: {},
  fnMap: {},
  branchMap: {},
  s: {},
  f: {},
  b: {},
  decisionMap: {
    0: { loc: loc(1, 2, 11), conditions: [loc(1, 2, 7), loc(1, 7, 11)], vectors: AND },
    1: { loc: loc(1, 11, 22), conditions: [loc(1, 11, 21), loc(1, 21, Infinity)], vectors: OR },
  },
  d: { 0: [0, 0, 0], 1: [0, 0, 0] },
});

// instrumented without `mcdc`
const b = (): FileCoverageData => ({
  path: "/src/b.js",
  statementMap: { 0: loc(1, 0, 11) },
  fnMap: {},
  branchMap: {},
  s: { 0: 1 },
  f: {},
  b: {},
});

function context(coverageMap: CoverageMap, dir = "./") {
  return createContext({
    dir,
    coverageMap,
    sourceFinder: (file) => {
      if (!(file in SOURCES)) throw new Error(`no source for ${file}`);
      return SOURCES[file];
    },
  });
}

describe("console reports", () => {
  beforeAll(() => {
    vi.stubEnv("FORCE_COLOR", "0");
    FileWriter.startCapture();
  });
  afterAll(() => {
    FileWriter.stopCapture();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    FileWriter.resetOutput();
  });

  function report(
    reporter: { execute(context: ReturnType<typeof createContext>): void },
    ...files: FileCoverageData[]
  ) {
    FileWriter.resetOutput();
    reporter.execute(context(createCoverageMap(Object.fromEntries(files.map((f) => [f.path, f])))));
    return FileWriter.getOutput();
  }

  it("text shows an MC/DC column", () => {
    expect(report(new TextReport({ maxCols: 120 }), a(), b())).toMatchInlineSnapshot(`
      "----------|---------|----------|---------|---------|---------|-------------------
      File      | % Stmts | % Branch | % Funcs | % Lines | % MC/DC | Uncovered Line #s 
      ----------|---------|----------|---------|---------|---------|-------------------
      All files |     100 |      100 |     100 |     100 |   33.33 |                   
       a.js     |     100 |      100 |     100 |     100 |   33.33 | 2                 
       b.js     |     100 |      100 |     100 |     100 |         |                   
      ----------|---------|----------|---------|---------|---------|-------------------
      "
    `);
  });

  it("text keeps the file names in narrow terminals", () => {
    const output = report(new TextReport({ maxCols: 60 }), a(), b());
    expect(output).toContain("File");
    expect(output).toContain("a.js");
    expect(output).toContain("b.js");
  });

  it("text shows no MC/DC column without MC/DC data", () => {
    const output = report(new TextReport({ maxCols: 120 }), b());
    expect(output).not.toContain("MC/DC");
    expect(output.split("\n")[1]).toBe(
      "File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s ",
    );
  });

  it("text does not skip files with full coverage but missing MC/DC", () => {
    const output = report(new TextReport({ maxCols: 120, skipFull: true }), a(), b());
    expect(output).toContain(" a.js ");
    expect(output).not.toContain(" b.js ");
  });

  it("text-summary shows an MC/DC line", () => {
    expect(report(new TextSummaryReport(), a(), b())).toMatchInlineSnapshot(`
      "
      =============================== Coverage summary ===============================
      Statements   : 100% ( 2/2 )
      Branches     : 100% ( 0/0 )
      Functions    : 100% ( 0/0 )
      Lines        : 100% ( 2/2 )
      MC/DC        : 33.33% ( 1/3 )
      ================================================================================
      "
    `);
    expect(report(new TextSummaryReport(), b())).not.toContain("MC/DC");
  });

  it("json-summary has MC/DC totals for files with MC/DC data", () => {
    const summary = JSON.parse(report(new JsonSummaryReport({ file: "-" }), a(), b()));
    const mcdc = { total: 3, covered: 1, skipped: 0, pct: 33.33 };
    expect(summary.total.mcdc).toEqual(mcdc);
    expect(summary["/src/a.js"].mcdc).toEqual(mcdc);
    expect(summary["/src/b.js"]).not.toHaveProperty("mcdc");
  });

  it("shows MC/DC of files without statements", () => {
    // e.g. `export default a && b`
    const noStatements = { ...a(), statementMap: {}, s: {} };
    // the html report must not change the summary of the reports after it
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-mcdc-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const map = createCoverageMap({ [noStatements.path]: noStatements });
    const ctx = context(map, dir);
    new HtmlReport({}).execute(ctx);
    FileWriter.resetOutput();
    new JsonSummaryReport({ file: "-" }).execute(ctx);
    expect(JSON.parse(FileWriter.getOutput())["/src/a.js"].mcdc.pct).toBe(33.33);

    const summary = JSON.parse(report(new JsonSummaryReport({ file: "-" }), noStatements));
    expect(summary["/src/a.js"].mcdc.pct).toBe(33.33);

    const output = report(new TextReport({ maxCols: 120 }), noStatements);
    expect(output.split("\n").find((line) => line.includes("a.js"))).toContain("33.33");

    // such a file is not empty
    const skipEmpty = report(new TextReport({ maxCols: 120, skipEmpty: true }), noStatements);
    expect(skipEmpty.split("\n").find((line) => line.includes("a.js"))).toContain("33.33");
    const htmlDir = fs.mkdtempSync(path.join(os.tmpdir(), "html-mcdc-"));
    onTestFinished(() => fs.rmSync(htmlDir, { recursive: true, force: true }));
    new HtmlReport({ skipEmpty: true }).execute(context(map, htmlDir));
    expect(fs.readFileSync(path.join(htmlDir, "index.html"), "utf8")).toContain("a.js");
  });

  it("json has the decisions and their hits", () => {
    const coverage = JSON.parse(report(new JsonReport({ file: "-" }), a(), b()));
    expect(coverage["/src/a.js"]).toEqual(a());
    expect(coverage["/src/b.js"]).toEqual(b());
  });

  it("lcov has MCDC records", () => {
    const output = report(new LcovOnlyReport({ file: "-", projectRoot: "/" }), a(), b());
    // `SF` paths use the separator of the OS
    expect(output.replace(/^SF:.*$/gm, (line) => line.replaceAll("\\", "/")))
      .toMatchInlineSnapshot(`
        "TN:
        SF:src/a.js
        FNF:0
        FNH:0
        DA:2,3
        LF:1
        LH:1
        BRF:0
        BRH:0
        MCDC:2,3,t,0,0,isOwner
        MCDC:2,3,f,0,0,isOwner
        MCDC:2,3,t,1,1,isShared
        MCDC:2,3,f,1,1,isShared
        MCDC:2,3,t,0,2,isNotRevoked
        MCDC:2,3,f,0,2,isNotRevoked
        MCF:6
        MCH:2
        end_of_record
        TN:
        SF:src/b.js
        FNF:0
        FNH:0
        DA:1,1
        LF:1
        LH:1
        BRF:0
        BRH:0
        end_of_record
        "
      `);
  });

  it("lcov leaves out MCDC records with `mcdc: false`", () => {
    const records = (output: string) =>
      output.split("\n").filter((line) => /^(MCDC|MCF|MCH):/.test(line));

    const lcovonly = report(new LcovOnlyReport({ file: "-", mcdc: false }), a(), b());
    expect(records(lcovonly)).toEqual([]);
    expect(lcovonly).toContain("BRH:0\nend_of_record");
    expect(records(report(new TextLcovReport({ mcdc: false }), a()))).toEqual([]);
    expect(records(report(new TextLcovReport({}), a()))).toHaveLength(8);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lcov-mcdc-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const map = createCoverageMap({ [a().path]: a() });
    new LcovReport({ mcdc: false }).execute(context(map, dir));
    expect(records(fs.readFileSync(path.join(dir, "lcov.info"), "utf8"))).toEqual([]);
    // the html report of `lcov` still shows MC/DC
    const html = fs.readFileSync(path.join(dir, "lcov-report", "index.html"), "utf8");
    expect(html).toContain("MC/DC");
  });

  it("lcov has MCDC records for ignored conditions", () => {
    const output = report(new LcovOnlyReport({ file: "-", projectRoot: "/" }), ignored());
    expect(output.split("\n").filter((line) => /^(MCDC|MCF|MCH):/.test(line))).toEqual([
      "MCDC:2,3,t,0,0,isOwner",
      "MCDC:2,3,f,0,0,isOwner",
      "MCDC:2,3,t,1,1,isShared",
      "MCDC:2,3,f,1,1,isShared",
      "MCDC:2,3,t,0,2,isNotRevoked",
      "MCDC:2,3,f,0,2,isNotRevoked",
      "MCF:6",
      "MCH:2",
    ]);
  });

  it("lcov leaves out decisions that it can't tell apart", () => {
    // `x = (a && b) ? (c || d) : 0;` has two decisions of 2 conditions on line 1
    const and = {
      loc: loc(1, 5, 11),
      conditions: [loc(1, 5, 6), loc(1, 10, 11)],
      vectors: ["F-", "TF", "TT"],
    };
    const or = {
      loc: loc(1, 16, 22),
      conditions: [loc(1, 16, 17), loc(1, 21, 22)],
      vectors: ["FF", "FT", "T-"],
    };
    const threeConditions = { ...a().decisionMap![0], loc: loc(1, 0, 30) };
    const output = report(new LcovOnlyReport({ file: "-" }), {
      ...b(),
      path: "/src/no-source.js",
      decisionMap: { 0: and, 1: or, 2: threeConditions },
      d: { 0: [1, 0, 1], 1: [1, 1, 1], 2: [1, 0, 1, 1, 0] },
    });

    const records = output.split("\n").filter((line) => /^(MCDC|MCF|MCH):/.test(line));
    expect(records).toEqual([
      "MCDC:1,2,t,1,0,condition 1",
      "MCDC:1,2,f,1,0,condition 1",
      "MCDC:1,2,t,0,1,condition 2",
      "MCDC:1,2,f,0,1,condition 2",
      "MCDC:1,3,t,0,0,condition 1",
      "MCDC:1,3,f,0,0,condition 1",
      "MCDC:1,3,t,1,1,condition 2",
      "MCDC:1,3,f,1,1,condition 2",
      "MCDC:1,3,t,0,2,condition 3",
      "MCDC:1,3,f,0,2,condition 3",
      "MCF:10",
      "MCH:4",
    ]);
  });

  it("lcov writes the records of a line together", () => {
    // merged coverage can have a decision of line 1 after one of line 2
    const line1 = { ...a().decisionMap![0], loc: loc(1, 0, 30) };
    const line2 = {
      loc: loc(2, 0, 6),
      conditions: [loc(2, 0, 1), loc(2, 5, 6)],
      vectors: ["F-", "TF", "TT"],
    };
    const output = report(new LcovOnlyReport({ file: "-" }), {
      ...b(),
      path: "/src/no-source.js",
      decisionMap: { 0: line2, 1: line1 },
      d: { 0: [1, 0, 1], 1: [1, 0, 1, 1, 0] },
    });

    const lines = output
      .split("\n")
      .filter((line) => line.startsWith("MCDC:"))
      .map((line) => line.split(",")[0]);
    expect(lines).toEqual([...Array(6).fill("MCDC:1"), ...Array(4).fill("MCDC:2")]);
  });

  it("lcov describes conditions with unknown end columns", () => {
    const original = a();
    original.decisionMap![0].conditions[2] = loc(2, 34, Infinity);
    // `Infinity` becomes `null` in JSON, e.g. with `--merge-reports`
    const data: FileCoverageData = JSON.parse(JSON.stringify(original));
    const output = report(new LcovOnlyReport({ file: "-" }), data);
    expect(output).toContain("MCDC:2,3,t,0,2,isNotRevoked");
    expect(output).not.toContain("isNotRevoked;");
  });

  it("lcov describes conditions without the code after them", () => {
    const output = report(new LcovOnlyReport({ file: "-" }), remapped());
    expect(output.split("\n").filter((line) => line.startsWith("MCDC:1,3,t,"))).toEqual([
      "MCDC:1,3,t,0,0,a!",
      "MCDC:1,3,t,0,1,b!",
      "MCDC:1,3,t,0,2,c!",
    ]);
  });

  it("lcov describes conditions without a source", () => {
    const output = report(new LcovOnlyReport({ file: "-" }), { ...a(), path: "/src/missing.js" });
    expect(output.split("\n").filter((line) => line.startsWith("MCDC:"))).toEqual([
      "MCDC:2,3,t,0,0,condition 1",
      "MCDC:2,3,f,0,0,condition 1",
      "MCDC:2,3,t,1,1,condition 2",
      "MCDC:2,3,f,1,1,condition 2",
      "MCDC:2,3,t,0,2,condition 3",
      "MCDC:2,3,f,0,2,condition 3",
    ]);
  });
});

describe("watermarks", () => {
  it("accepts watermarks without MC/DC", () => {
    const watermarks = Object.freeze({
      statements: [10, 20],
      functions: [10, 20],
      branches: [10, 20],
      lines: [10, 20],
    } satisfies Watermarks);
    const ctx = createContext({ coverageMap: createCoverageMap({}), watermarks });

    expect(ctx.watermarks).toEqual({ ...watermarks, mcdc: [50, 80] });
    expect(watermarks).not.toHaveProperty("mcdc");
  });
});

describe("html report", () => {
  function render(...files: FileCoverageData[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-mcdc-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));

    const map = createCoverageMap(Object.fromEntries(files.map((f) => [f.path, f])));
    new HtmlReport({}).execute(context(map, dir));
    return (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
  }

  it("shows MC/DC in the summary table", () => {
    const index = render(a(), b())("index.html");

    expect(index).toContain('<th data-col="mcdc" data-type="number" data-fmt="pct" class="pct">');
    expect(index).toMatch(/<span class="strong">33.33% <\/span>\s*<span class="quiet">MC\/DC/);
    // a.js has MC/DC data, b.js not
    expect(index).toContain('<td data-value="33.33" class="pct low">33.33%</td>');
    expect(index).toContain('<td data-value="3" class="abs low">1/3</td>');
    expect(index).toContain('<td data-value="" class="pct"></td>');
  });

  it("shows no MC/DC without MC/DC data", () => {
    const read = render(b());
    expect(read("index.html")).not.toContain("MC/DC");
    expect(read("b.js.html")).not.toContain("MC/DC");
  });

  it("marks the conditions without an independence pair", () => {
    const file = render(a(), b())("a.js.html");

    expect(file).toMatch(/<span class="strong">33.33% <\/span>\s*<span class="quiet">MC\/DC/);
    const marked = [...file.matchAll(/<span class="cmcdc-no" title="([^"]*)" >([^<]*)<\/span>/g)];
    expect(marked.map(([, title, text]) => [text, title])).toEqual([
      [
        "isOwner",
        "condition 1 of 3 has no MC/DC independence pair, missing test vector T-T " +
          "(T: truthy, F: falsy, -: not evaluated, for each condition)",
      ],
      [
        "isNotRevoked",
        "condition 3 of 3 has no MC/DC independence pair, missing test vector FTF or T-T " +
          "(T: truthy, F: falsy, -: not evaluated, for each condition)",
      ],
    ]);
  });

  it("marks the ignored conditions as skipped", () => {
    const read = render(ignored());
    const file = read("a.js.html");

    expect(file).toMatch(/<span class="strong">50% <\/span>\s*<span class="quiet">MC\/DC/);
    expect(file).toMatch(
      /<span class="strong">1 MC\/DC condition<\/span>\s*<span class="quiet">Ignored/,
    );
    expect(read("index.html")).toContain('<td data-value="2" class="abs medium">1/2</td>');

    const marked = [
      ...file.matchAll(/<span class="(cmcdc-\w+)" title="([^"]*)" >([^<]*)<\/span>/g),
    ];
    expect(marked.map(([, name, title, text]) => [text, name, title])).toEqual([
      ["isOwner", "cmcdc-no", expect.stringContaining("condition 1 of 3 has no MC/DC")],
      ["isNotRevoked", "cmcdc-skip", "condition 3 of 3 is ignored for MC/DC"],
    ]);

    // also when the ignored condition has an independence pair
    const covered = ignored();
    covered.decisionMap![0].ignored = [1];
    expect(render(covered)("a.js.html")).toContain(
      '<span class="cmcdc-skip" title="condition 2 of 3 is ignored for MC/DC" >isShared</span>',
    );
  });

  it("uses the outcomes of the decision for the missing test vectors", () => {
    // as if the decision was the statement `(isOwner || isShared) && (isNotRevoked || update());`,
    // which is true when it calls `update`
    const data = a();
    data.decisionMap![0].outcomes = ["F", "T", "F", "T", "F"];
    const file = render(data)("a.js.html");

    const marked = [
      ...file.matchAll(/<span class="cmcdc-no" title="([^"]*) \(T:[^"]*" >([^<]*)</g),
    ];
    expect(marked.map(([, title, text]) => [text, title])).toEqual([
      ["isShared", "condition 2 of 3 has no MC/DC independence pair, missing test vector FTF"],
      [
        "isNotRevoked",
        "condition 3 of 3 has no MC/DC independence pair, missing test vector FTF or T-T",
      ],
    ]);
  });

  it("marks conditions that end where the next one starts apart", () => {
    const file = render(remapped())("remapped.ts.html");
    const marked = [...file.matchAll(/<span class="cmcdc-no" title="[^"]*" >([^<]*)<\/span>/g)];
    // the others are underlined up to the next code that has a location in the source map
    expect(marked.map(([, text]) => text)).toEqual(["a!", "b!) &amp;&amp;", "c!;"]);
    // without the indentation before it
    expect(file).toContain('\n  <span class="cmcdc-no"');
  });

  it("marks touching conditions apart, also of different decisions", () => {
    const file = render(touching())("touching.ts.html");
    const marked = [...file.matchAll(/<span class="cmcdc-no" title="[^"]*" >([^<]*)<\/span>/g)];
    // `<any>` is not code that a condition can't end with
    expect(marked.map(([, text]) => text)).toEqual(["a", "b!, ", "b || &lt;any&gt;", "c);"]);
  });

  it("shows the source of decisions without hits", () => {
    const file = render({ ...a(), d: {} })("a.js.html");
    expect(file).not.toContain("Cannot read properties");
    expect(file).toContain("missing test vectors FF- and T-T");
  });

  it("suggests a whole independence pair when no vector of one was hit", () => {
    const file = render({ ...a(), d: { 0: [0, 0, 0, 0, 0] } })("a.js.html");
    expect(file).toContain(
      "condition 1 of 3 has no MC/DC independence pair, missing test vectors FF- and T-T",
    );
  });
});
