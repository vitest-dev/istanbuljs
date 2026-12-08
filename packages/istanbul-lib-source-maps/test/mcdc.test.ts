import { TraceMap } from "@jridgewell/trace-mapping";
import type { EncodedSourceMap } from "@jridgewell/trace-mapping";
import { createCoverageMap } from "@vitest/istanbul-lib-coverage";
import type { DecisionMapping, FileCoverageData, Range } from "@vitest/istanbul-lib-coverage";
import { createInstrumenter } from "@vitest/istanbul-lib-instrument";
import { transformSync } from "rolldown/utils";
import { describe, expect, it } from "vitest";

import type { Mapping } from "../src/get-mapping";
import { SourceMapTransformer } from "../src/transformer";

const loc = (line: number, start: number, end: number): Range => ({
  start: { line, column: start },
  end: { line, column: end },
});

const AND = ["F-", "TF", "TT"];

// a decision `a && b` on `line`
const decision = (line: number, vectors = AND): DecisionMapping => ({
  loc: loc(line, 0, 20),
  conditions: [loc(line, 0, 5), loc(line, 6, 20)],
  vectors,
});

const coverage = (path: string, data: Partial<FileCoverageData>): FileCoverageData => ({
  path,
  statementMap: {},
  fnMap: {},
  branchMap: {},
  s: {},
  f: {},
  b: {},
  ...data,
});

// Maps generated line `n` to line `n + 10` of `/original.ts` and shifts the columns by 2.
// Some columns are special to test what can't be mapped:
// - columns from 30 on: no mapping
// - column 15: maps into `/other.ts`
// - column 10: maps to the same location as column 0
function getMapping(_: TraceMap, { start, end }: Range): Mapping | null {
  if (start.column >= 30 || end.column >= 30) return null;
  const column = (c: number) => (c === 10 ? 2 : c + 2);
  return {
    source: start.column === 15 ? "/other.ts" : "/original.ts",
    loc: {
      start: { line: start.line + 10, column: column(start.column) },
      end: { line: end.line + 10, column: column(end.column) },
    },
  };
}

async function transform(...files: FileCoverageData[]) {
  const map = createCoverageMap({});
  files.forEach((file) => map.addFileCoverage(file));
  const transformer = new SourceMapTransformer(() => ({}) as TraceMap, { getMapping });
  return remap(transformer, map);
}

const remap = (transformer: SourceMapTransformer, map: ReturnType<typeof createCoverageMap>) =>
  transformer.transform(map).then((mapped) => mapped.data);

describe("remapping MC/DC decisions", () => {
  it("maps the decision and its conditions", async () => {
    const mapped = await transform(
      coverage("/generated.js", {
        decisionMap: { 0: { ...decision(1), conditions: [loc(1, 0, 5), loc(1, 6, 20)] } },
        d: { 0: [1, 0, 2] },
      }),
    );

    expect(Object.keys(mapped)).toEqual(["/original.ts"]);
    expect(mapped["/original.ts"].decisionMap).toEqual({
      0: {
        loc: loc(11, 2, 22),
        conditions: [loc(11, 2, 7), loc(11, 8, 22)],
        vectors: AND,
      },
    });
    expect(mapped["/original.ts"].d).toEqual({ 0: [1, 0, 2] });
  });

  it("keeps the ignored conditions", async () => {
    const mapped = await transform(
      coverage("/generated.js", {
        decisionMap: { 0: { ...decision(1), ignored: [1] }, 1: decision(2) },
        d: { 0: [1, 0, 2], 1: [0, 0, 0] },
      }),
    );

    expect(mapped["/original.ts"].decisionMap![0].ignored).toEqual([1]);
    expect(mapped["/original.ts"].decisionMap![1]).not.toHaveProperty("ignored");
  });

  it("keeps the outcomes of the test vectors", async () => {
    const outcomes = ["T", "F", "F"];
    const mapped = await transform(
      coverage("/generated.js", {
        decisionMap: { 0: { ...decision(1), outcomes }, 1: decision(2) },
        d: { 0: [1, 0, 2], 1: [0, 0, 0] },
      }),
    );

    expect(mapped["/original.ts"].decisionMap![0].outcomes).toEqual(outcomes);
    expect(mapped["/original.ts"].decisionMap![1]).not.toHaveProperty("outcomes");
  });

  it("drops decisions with a condition that can't be mapped", async () => {
    const unmapped = { ...decision(2), conditions: [loc(2, 0, 5), loc(2, 30, 35)] };
    const mapped = await transform(
      coverage("/generated.js", {
        statementMap: { 0: loc(1, 0, 20) },
        s: { 0: 1 },
        decisionMap: {
          0: unmapped,
          1: { ...decision(3), conditions: [loc(3, 0, 5), loc(3, 6, 8)] },
        },
        d: { 0: [1, 1, 1], 1: [0, 0, 1] },
      }),
    );

    expect(mapped["/original.ts"].decisionMap).toEqual({
      0: { loc: loc(13, 2, 22), conditions: [loc(13, 2, 7), loc(13, 8, 10)], vectors: AND },
    });
    expect(mapped["/original.ts"].d).toEqual({ 0: [0, 0, 1] });
  });

  it("drops decisions whose conditions map into different sources", async () => {
    const split = { ...decision(1), conditions: [loc(1, 0, 5), loc(1, 15, 20)] };
    const mapped = await transform(
      coverage("/generated.js", {
        statementMap: { 0: loc(1, 0, 20) },
        s: { 0: 1 },
        decisionMap: { 0: split },
        d: { 0: [1, 1, 1] },
      }),
    );

    expect(Object.keys(mapped)).toEqual(["/original.ts"]);
    expect(mapped["/original.ts"].decisionMap).toEqual({});
    expect(mapped["/original.ts"].d).toEqual({});
  });

  it("drops decisions whose conditions map to the same location", async () => {
    // e.g. a macro that expands into several conditions
    const mapped = await transform(
      coverage("/generated.js", {
        statementMap: { 0: loc(1, 0, 20) },
        s: { 0: 1 },
        decisionMap: { 0: { ...decision(1), conditions: [loc(1, 0, 5), loc(1, 10, 5)] } },
        d: { 0: [1, 1, 1] },
      }),
    );

    expect(mapped["/original.ts"].decisionMap).toEqual({});
  });

  it("drops decisions whose conditions overlap or are out of order", async () => {
    // e.g. code that a transpiler added for `a.x ??= b`
    for (const conditions of [
      [loc(1, 0, 8), loc(1, 6, 9)],
      [loc(1, 6, 8), loc(1, 0, 5)],
    ]) {
      const mapped = await transform(
        coverage("/generated.js", {
          statementMap: { 0: loc(1, 0, 20) },
          s: { 0: 1 },
          decisionMap: { 0: { ...decision(1), conditions } },
          d: { 0: [1, 1, 1] },
        }),
      );

      expect(mapped["/original.ts"].decisionMap).toEqual({});
    }
  });

  it("spans the conditions when the decision itself can't be mapped", async () => {
    const mapped = await transform(
      coverage("/generated.js", {
        decisionMap: {
          0: { ...decision(1), loc: loc(1, 0, 40), conditions: [loc(1, 0, 5), loc(1, 6, 8)] },
        },
        d: { 0: [0, 1, 0] },
      }),
    );

    expect(mapped["/original.ts"].decisionMap![0].loc).toEqual(loc(11, 2, 10));
  });

  it("adds the hits of generated files that map to the same decision", async () => {
    const generated = (path: string, hits: number[]) =>
      coverage(path, {
        decisionMap: { 0: { ...decision(1), conditions: [loc(1, 0, 5), loc(1, 6, 8)] } },
        d: { 0: hits },
      });
    const mapped = await transform(generated("/a.js", [1, 0, 0]), generated("/b.js", [0, 2, 1]));

    expect(Object.keys(mapped)).toEqual(["/original.ts"]);
    expect(mapped["/original.ts"].decisionMap).toEqual({
      0: { loc: loc(11, 2, 22), conditions: [loc(11, 2, 7), loc(11, 8, 10)], vectors: AND },
    });
    expect(mapped["/original.ts"].d).toEqual({ 0: [1, 2, 1] });
  });

  it("only tracks decisions for coverage that has them", async () => {
    const statements = { statementMap: { 0: loc(1, 0, 20) }, s: { 0: 1 } };

    const without = await transform(coverage("/generated.js", statements));
    expect(without["/original.ts"].toJSON()).not.toHaveProperty("decisionMap");
    expect(without["/original.ts"].toJSON()).not.toHaveProperty("d");

    // MC/DC enabled, but the file has no decisions
    const empty = await transform(
      coverage("/generated.js", { ...statements, decisionMap: {}, d: {} }),
    );
    expect(empty["/original.ts"].decisionMap).toEqual({});
    expect(empty["/original.ts"].d).toEqual({});
  });

  it("keeps the decisions of files without a source map", async () => {
    const data = coverage("/plain.js", { decisionMap: { 0: decision(1) }, d: { 0: [0, 1, 0] } });
    const map = createCoverageMap({});
    map.addFileCoverage(data);

    const mapped = await remap(new SourceMapTransformer(() => undefined), map);

    expect(mapped["/plain.js"].decisionMap).toEqual({ 0: decision(1) });
    expect(mapped["/plain.js"].d).toEqual({ 0: [0, 1, 0] });
  });
});

describe("remapping MC/DC decisions of transpiled code", () => {
  it("maps the conditions back to the TypeScript source", async () => {
    // the type annotations and the interface are removed, so lines and columns move
    const source = [
      "interface User {",
      "  owner: boolean;",
      "}",
      "",
      "function canAccess(user: User, shared: boolean, revoked?: boolean): boolean {",
      "  return ((user.owner as boolean) || shared) && !revoked;",
      "}",
      "",
      "(globalThis as any).canAccess = canAccess;",
    ].join("\n");
    const { code, map } = transformSync("/src/access.ts", source, { sourcemap: true });

    const coverageVariable = "__mcdc_remap_coverage__";
    const instrumenter = createInstrumenter({ mcdc: true, coverageVariable, esModules: false });
    new Function(instrumenter.instrumentSync(code, "/src/access.js"))();

    const g = globalThis as any;
    g.canAccess({ owner: false }, false, false);
    g.canAccess({ owner: true }, false, false);
    const coverageMap = createCoverageMap(g[coverageVariable]);
    delete g[coverageVariable];
    delete g.canAccess;

    const transformer = new SourceMapTransformer(
      () => new TraceMap(map as unknown as EncodedSourceMap),
    );
    const mapped = (await transformer.transform(coverageMap)).fileCoverageFor("/src/access.ts");

    // the end columns depend on the precision of the source map, compare the starts
    const line = source.split("\n")[5];
    const { conditions, vectors } = mapped.decisionMap![0];
    expect(conditions.map(({ start }) => start)).toEqual(
      ["user.owner", "shared", "!revoked"].map((text) => ({ line: 6, column: line.indexOf(text) })),
    );
    expect(vectors).toEqual(["FF-", "FTF", "FTT", "T-F", "T-T"]);
    expect(mapped.d).toEqual({ 0: [1, 0, 0, 0, 1] });
    expect(mapped.getIndependencePairs()).toEqual({ 0: [[0, 4], null, null] });
  });

  // the conditions of the TypeScript `source` with their text, without what a source map that
  // maps only the starts of tokens adds to the ends
  const remapConditions = async (source: string, target = "esnext") => {
    const { code, map } = transformSync("/src/file.ts", source, { sourcemap: true, target });
    const instrumenter = createInstrumenter({ mcdc: true, esModules: true });
    instrumenter.instrumentSync(code, "/src/file.js");
    const coverageMap = createCoverageMap({ "/src/file.js": instrumenter.lastFileCoverage() });

    const transformer = new SourceMapTransformer(
      () => new TraceMap(map as unknown as EncodedSourceMap),
    );
    const mapped = (await transformer.transform(coverageMap)).fileCoverageFor("/src/file.ts");
    const lines = source.split("\n");
    return Object.values(mapped.decisionMap!).map(({ conditions }) =>
      conditions.map(({ start }) => `${start.line}: ${lines[start.line - 1].slice(start.column)}`),
    );
  };

  it("starts conditions at their own code when it has no mapping", async () => {
    // the `(` has no mapping, the one before it is of `a`
    expect(
      await remapConditions("export const r = (a: any, b: any) => a && (b ?? 0) > 1;"),
    ).toEqual([["1: a && (b ?? 0) > 1;", "1: (b ?? 0) > 1;"]]);
    // the code up to the next mapping changed, so the condition starts there
    expect(
      await remapConditions("export const r = (a: any, b: any) => a! && (b! as number) > 1;"),
    ).toEqual([["1: a! && (b! as number) > 1;", "1: b! as number) > 1;"]]);
    expect(
      await remapConditions(
        ["export const r = (a: any, b: any) =>", "  a &&", "  (b ?? 0) > 1;"].join("\n"),
      ),
    ).toEqual([["2: a &&", "3: b ?? 0) > 1;"]]);
  });

  it("starts decisions at their own code when it has no mapping", async () => {
    const source = [
      "export const f = (a: boolean, b: boolean, c: boolean) =>",
      "  (a || b) && !c;",
    ].join("\n");
    const { code, map } = transformSync("/src/file.ts", source, { sourcemap: true });
    const instrumenter = createInstrumenter({ mcdc: true, esModules: true });
    instrumenter.instrumentSync(code, "/src/file.js");
    const coverageMap = createCoverageMap({ "/src/file.js": instrumenter.lastFileCoverage() });

    const transformer = new SourceMapTransformer(
      () => new TraceMap(map as unknown as EncodedSourceMap),
    );
    const mapped = (await transformer.transform(coverageMap)).fileCoverageFor("/src/file.ts");
    // at `a`, not at `=>` on the line before the `(`
    expect(mapped.decisionMap![0].loc.start).toEqual({ line: 2, column: 3 });
  });

  it("drops the decisions of code that a transpiler added", async () => {
    // `??=` is lowered to `(_a = a.x) !== null && _a !== void 0 ? _a : a.x = …`
    expect(
      await remapConditions(
        "export const f = (a: any, b: any) => { a.x ??= b.y || b.z; };",
        "es2018",
      ),
    ).toEqual([["1: b.y || b.z; };", "1: b.z; };"]]);
  });
});
