import { describe, expect, it } from "vitest";

import { createCoverageMap, createCoverageSummary } from "../src";
import { CoverageSummary } from "../src/coverage-summary";
import { FileCoverage } from "../src/file-coverage";
import type { DecisionMapping, FileCoverageData, Range } from "../src/file-coverage";
import { findIndependencePairs } from "../src/mcdc";

const loc = (line: number, start: number, end: number): Range => ({
  start: { line, column: start },
  end: { line, column: end },
});

// a decision on `line` with one condition per character of its vectors
const decision = (line: number, vectors: string[], end = 50): DecisionMapping => ({
  loc: loc(line, 0, end),
  conditions: [...vectors[0]].map((_, i) => loc(line, i * 10, i * 10 + 5)),
  vectors,
});

const coverage = (data: Partial<FileCoverageData>) =>
  new FileCoverage({
    path: "/source.js",
    statementMap: {},
    fnMap: {},
    branchMap: {},
    s: {},
    f: {},
    b: {},
    ...data,
  });

// `(isOwner || isShared) && isNotRevoked`
const CAN_ACCESS = ["FF-", "FTF", "FTT", "T-F", "T-T"];
// `a && b`
const AND = ["F-", "TF", "TT"];
// `a || b`
const OR = ["FF", "FT", "T-"];

describe("MC/DC coverage data", () => {
  it("is not tracked by empty coverage by default", () => {
    const cov = new FileCoverage("/source.js");
    expect(cov.decisionMap).toBeUndefined();
    expect(cov.d).toBeUndefined();
    expect(cov.toSummary().mcdc).toBeUndefined();
  });

  it("is tracked by empty coverage when enabled", () => {
    const cov = new FileCoverage("/source.js", false, true);
    expect(cov.decisionMap).toEqual({});
    expect(cov.d).toEqual({});
    expect(cov.bT).toBeUndefined();
    expect(cov.toJSON()).toMatchObject({ decisionMap: {}, d: {} });
  });

  it("resets the hits of test vectors", () => {
    const cov = coverage({
      decisionMap: { 0: decision(1, AND), 1: decision(2, OR) },
      d: { 0: [1, 2, 3], 1: [0, 4, 0] },
    });
    cov.resetHits();
    expect(cov.d).toEqual({ 0: [0, 0, 0], 1: [0, 0, 0] });
    expect(cov.decisionMap).toEqual({ 0: decision(1, AND), 1: decision(2, OR) });
  });
});

describe("merging MC/DC coverage", () => {
  it("adds the hits of the same decisions", () => {
    const a = coverage({
      decisionMap: { 0: decision(1, AND), 1: decision(2, OR) },
      d: { 0: [1, 0, 0], 1: [0, 1, 0] },
    });
    const b = coverage({
      decisionMap: { 0: decision(1, AND), 1: decision(2, OR) },
      d: { 0: [1, 1, 0], 1: [0, 0, 2] },
    });

    a.merge(b);

    expect(a.decisionMap).toEqual({ 0: decision(1, AND), 1: decision(2, OR) });
    expect(a.d).toEqual({ 0: [2, 1, 0], 1: [0, 1, 2] });
  });

  it("matches decisions by location, not by index", () => {
    const a = coverage({
      decisionMap: { 0: decision(1, AND), 1: decision(2, OR) },
      d: { 0: [1, 0, 0], 1: [0, 1, 0] },
    });
    // e.g. a chunk of the same file that does not contain the first decision
    const b = coverage({
      decisionMap: { 0: decision(2, OR), 1: decision(3, AND) },
      d: { 0: [0, 0, 1], 1: [0, 0, 5] },
    });

    a.merge(b);

    expect(a.decisionMap).toEqual({
      0: decision(1, AND),
      1: decision(2, OR),
      2: decision(3, AND),
    });
    expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 1, 1], 2: [0, 0, 5] });
  });

  it("keeps decisions with the same location but different test vectors apart", () => {
    const a = coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [1, 0, 0] } });
    const b = coverage({ decisionMap: { 0: decision(1, OR) }, d: { 0: [0, 0, 1] } });

    a.merge(b);

    expect(a.decisionMap).toEqual({ 0: decision(1, AND), 1: decision(1, OR) });
    expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 0, 1] });
  });

  it("does not pair hits of different conditions after constant folding", () => {
    // Two transforms of the same expression keep different middle operands.
    const first = decision(1, ["F--", "TF-", "TTF", "TTT"]);
    const second = {
      ...first,
      conditions: [first.conditions[0], loc(1, 16, 19), first.conditions[2]],
    };
    const a = coverage({ decisionMap: { 0: first }, d: { 0: [0, 1, 0, 0] } });
    const b = coverage({ decisionMap: { 0: second }, d: { 0: [0, 0, 0, 1] } });

    a.merge(b);

    expect(a.decisionMap).toEqual({ 0: first, 1: second });
    expect(a.d).toEqual({ 0: [0, 1, 0, 0], 1: [0, 0, 0, 1] });
    expect(a.toSummary().mcdc).toMatchObject({ covered: 0, total: 6 });
  });

  it("keeps decisions with different ignored conditions apart", () => {
    const first = { ...decision(1, AND), ignored: [0] };
    const second = { ...decision(1, AND), ignored: [1] };
    const a = coverage({ decisionMap: { 0: first }, d: { 0: [1, 0, 0] } });
    const b = coverage({ decisionMap: { 0: second }, d: { 0: [0, 0, 1] } });

    a.merge(b);

    expect(a.toSummary().mcdc).toMatchObject({ covered: 0, total: 2, skipped: 2 });
  });

  it("keeps decisions with different outcomes apart", () => {
    const first = decision(1, AND);
    const second = { ...decision(1, AND), outcomes: ["F", "T", "F"] };
    const a = coverage({ decisionMap: { 0: first }, d: { 0: [1, 0, 0] } });
    const b = coverage({ decisionMap: { 0: second }, d: { 0: [0, 0, 1] } });

    a.merge(b);
    a.merge(b);

    expect(a.decisionMap).toEqual({ 0: first, 1: second });
    expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 0, 2] });
  });

  it("does not add the hits of a containing decision", () => {
    // statements and branches get the hits of the nearest containing range, but the
    // vectors of another decision mean something else
    const outer = { ...decision(1, AND, 50), conditions: [loc(1, 0, 5), loc(1, 10, 40)] };
    const inner = { ...decision(1, OR, 30), loc: loc(1, 15, 30) };
    const a = coverage({ decisionMap: { 0: outer }, d: { 0: [1, 2, 3] } });
    const b = coverage({ decisionMap: { 0: inner }, d: { 0: [0, 4, 0] } });

    a.merge(b);

    expect(a.decisionMap).toEqual({ 0: outer, 1: inner });
    expect(a.d).toEqual({ 0: [1, 2, 3], 1: [0, 4, 0] });
  });

  describe("with unknown end columns", () => {
    // `null` once serialized as JSON, `Infinity` before that
    const unknownEnd = ({ start, end }: Range, column: number | null = null): Range => ({
      start,
      end: { line: end.line, column: column as never },
    });
    const unknownLoc = (d: DecisionMapping): DecisionMapping => ({ ...d, loc: unknownEnd(d.loc) });
    // e.g. `return a && b;` when the mappings of the source map end at the last identifier
    const unknownLast = (d: DecisionMapping, column?: number | null): DecisionMapping => ({
      ...d,
      loc: unknownEnd(d.loc, column),
      conditions: d.conditions.map((c, i, all) =>
        i === all.length - 1 ? unknownEnd(c, column) : c,
      ),
    });

    it("merges decisions", () => {
      const a = coverage({ decisionMap: { 0: unknownLoc(decision(1, AND)) }, d: { 0: [1, 0, 0] } });
      const b = coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 1, 0] } });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: decision(1, AND) });
      expect(a.d).toEqual({ 0: [1, 1, 0] });
    });

    it.each([null, Infinity])("merges decisions whose last condition ends at %s", (column) => {
      const unknown = () =>
        coverage({
          decisionMap: { 0: unknownLast(decision(1, AND), column) },
          d: { 0: [1, 0, 0] },
        });
      const known = () => coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 0, 1] } });

      const a = unknown();
      a.merge(known());
      expect(a.decisionMap).toEqual({ 0: decision(1, AND) });
      expect(a.d).toEqual({ 0: [1, 0, 1] });
      expect(a.toSummary().mcdc).toMatchObject({ covered: 1, total: 2 });

      const b = known();
      b.merge(unknown());
      expect(b.decisionMap).toEqual({ 0: decision(1, AND) });
      expect(b.d).toEqual({ 0: [1, 0, 1] });
    });

    it("merges decisions that are unknown on both sides", () => {
      const a = coverage({
        decisionMap: { 0: unknownLast(decision(1, AND), Infinity) },
        d: { 0: [1, 0, 0] },
      });
      const b = coverage({
        decisionMap: { 0: unknownLast(decision(1, AND), null) },
        d: { 0: [0, 0, 1] },
      });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: unknownLast(decision(1, AND), Infinity) });
      expect(a.d).toEqual({ 0: [1, 0, 1] });
    });

    it("uses the known end columns of both sides", () => {
      const lastCondition = unknownLast(decision(1, AND));
      const a = coverage({
        decisionMap: { 0: { ...lastCondition, loc: decision(1, AND).loc } },
        d: { 0: [1, 0, 0] },
      });
      const b = coverage({ decisionMap: { 0: unknownLoc(decision(1, AND)) }, d: { 0: [0, 0, 1] } });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: decision(1, AND) });
      expect(a.d).toEqual({ 0: [1, 0, 1] });
    });

    it("keeps decisions with a different known end column apart", () => {
      const first = unknownLast(decision(1, AND));
      const second = {
        ...decision(1, AND),
        conditions: [loc(1, 0, 3), decision(1, AND).conditions[1]],
      };
      const a = coverage({ decisionMap: { 0: first }, d: { 0: [1, 0, 0] } });
      const b = coverage({ decisionMap: { 0: second }, d: { 0: [0, 0, 1] } });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: first, 1: second });
      expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 0, 1] });
    });

    it("keeps decisions with different vectors or ignored conditions apart", () => {
      const a = coverage({
        decisionMap: { 0: unknownLast(decision(1, AND)) },
        d: { 0: [1, 0, 0] },
      });
      const b = coverage({
        decisionMap: { 0: decision(1, OR), 1: { ...decision(1, AND), ignored: [0] } },
        d: { 0: [0, 0, 1], 1: [0, 0, 1] },
      });

      a.merge(b);

      expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 0, 1], 2: [0, 0, 1] });
    });

    it("does not guess between several matching decisions", () => {
      const first = decision(1, AND);
      const second = { ...first, conditions: [first.conditions[0], loc(1, 10, 12)] };
      const a = coverage({ decisionMap: { 0: unknownLast(first) }, d: { 0: [1, 0, 0] } });
      const b = coverage({
        decisionMap: { 0: first, 1: second },
        d: { 0: [0, 0, 1], 1: [0, 0, 1] },
      });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: unknownLast(first), 1: first, 2: second });
      expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 0, 1], 2: [0, 0, 1] });
    });

    it("does not resolve to a decision that is already present", () => {
      const a = coverage({
        decisionMap: { 0: unknownLast(decision(1, AND)), 1: decision(1, AND) },
        d: { 0: [1, 0, 0], 1: [0, 1, 0] },
      });
      const b = coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 0, 1] } });

      a.merge(b);

      expect(a.decisionMap).toEqual({ 0: unknownLast(decision(1, AND)), 1: decision(1, AND) });
      expect(a.d).toEqual({ 0: [1, 0, 0], 1: [0, 1, 1] });
    });
  });

  it("does not share the hits with the merged coverage", () => {
    const other = coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 0, 1] } });
    const merged = coverage({ decisionMap: {}, d: {} });
    merged.merge(other);
    merged.resetHits();
    expect(other.d).toEqual({ 0: [0, 0, 1] });
  });

  it("keeps the decisions of coverage that has them", () => {
    const withDecisions = () =>
      coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [1, 0, 0] } });

    const a = coverage({});
    a.merge(withDecisions());
    expect(a.decisionMap).toEqual({ 0: decision(1, AND) });
    expect(a.d).toEqual({ 0: [1, 0, 0] });

    const b = withDecisions();
    b.merge(coverage({}));
    expect(b.decisionMap).toEqual({ 0: decision(1, AND) });
    expect(b.d).toEqual({ 0: [1, 0, 0] });
  });

  it("does not add decisions when neither coverage has them", () => {
    const a = coverage({});
    a.merge(coverage({}));
    expect(a.toJSON()).not.toHaveProperty("decisionMap");
    expect(a.toJSON()).not.toHaveProperty("d");
  });

  it("replaces empty coverage of files that were not loaded", () => {
    const placeholder = coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 0, 0] } });
    placeholder.data.all = true;

    placeholder.merge(coverage({ decisionMap: { 0: decision(1, AND) }, d: { 0: [0, 0, 1] } }));
    expect(placeholder.d).toEqual({ 0: [0, 0, 1] });
  });
});

describe("independence pairs", () => {
  const pairs = (vectors: string[], hits: number[]) =>
    findIndependencePairs(decision(1, vectors), hits);

  it("needs a hit vector where the condition is falsy and one where it is truthy", () => {
    expect(pairs(AND, [0, 0, 0])).toEqual([null, null]);
    expect(pairs(AND, [0, 1, 1])).toEqual([null, [1, 2]]);
    expect(pairs(AND, [1, 0, 1])).toEqual([[0, 2], null]);
    expect(pairs(AND, [1, 1, 1])).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  it("needs the outcomes to differ", () => {
    // `T-` and `FT` flip `a` but are both true
    expect(pairs(OR, [0, 1, 1])).toEqual([null, null]);
    expect(pairs(OR, [1, 1, 1])).toEqual([
      [0, 2],
      [0, 1],
    ]);
  });

  it("allows any value for conditions that were not evaluated", () => {
    // `FF-` and `FTT` differ in `isNotRevoked` only where `FF-` didn't evaluate it
    expect(pairs(CAN_ACCESS, [1, 0, 1, 0, 0])).toEqual([null, [0, 2], null]);
  });

  it("needs the other conditions evaluated in both vectors to match", () => {
    // the example of https://github.com/vitest-dev/vitest/issues/11617: 100% branch
    // coverage, but `T-F` and `FTT` differ in two evaluated conditions
    expect(pairs(CAN_ACCESS, [0, 0, 1, 1, 0])).toEqual([null, null, null]);
    // only `FF-` and `T-T` show the effect of `isOwner`: against the other vectors,
    // either the outcome is the same or `isNotRevoked` differs too
    expect(pairs(CAN_ACCESS, [1, 1, 1, 1, 0])).toEqual([null, [0, 2], [1, 2]]);
    expect(pairs(CAN_ACCESS, [1, 0, 1, 1, 1])).toEqual([
      [0, 4],
      [0, 2],
      [3, 4],
    ]);
  });

  it("use the outcomes of the decision when it has them", () => {
    // `(a || b) && (c || update());` is true when it calls `update`
    const effect = { ...decision(1, CAN_ACCESS), outcomes: ["F", "T", "F", "T", "F"] };

    // `FF-` and `T-F` show the effect of `a`, though the last evaluated condition is
    // falsy in both
    expect(findIndependencePairs(effect, [1, 1, 1, 1, 0])).toEqual([
      [0, 3],
      [0, 1],
      [1, 2],
    ]);
    // `FF-` and `T-T` don't: `update` is not called in either
    expect(findIndependencePairs(effect, [1, 1, 1, 0, 1])).toEqual([null, [0, 1], [1, 2]]);
  });

  it("are listed by decision", () => {
    const cov = coverage({
      decisionMap: { 0: decision(1, AND), 1: decision(2, OR) },
      d: { 0: [1, 1, 1], 1: [1, 0, 0] },
    });
    expect(cov.getIndependencePairs()).toEqual({
      0: [
        [0, 2],
        [1, 2],
      ],
      1: [null, null],
    });
    expect(coverage({}).getIndependencePairs()).toEqual({});
  });
});

describe("MC/DC summary", () => {
  const cov = () =>
    coverage({
      path: "/a.js",
      decisionMap: { 0: decision(1, AND), 1: decision(2, CAN_ACCESS) },
      d: { 0: [1, 1, 1], 1: [0, 0, 1, 1, 0] },
    });

  it("counts the conditions that have an independence pair", () => {
    expect(cov().toSummary().mcdc).toEqual({ total: 5, covered: 2, skipped: 0, pct: 40 });
  });

  it("skips the ignored conditions", () => {
    const ignored = (indices: number[], hits: number[]) =>
      coverage({
        decisionMap: { 0: { ...decision(1, CAN_ACCESS), ignored: indices } },
        d: { 0: hits },
      });

    // only `isShared` has an independence pair: `FF-` and `FTT`
    const hits = [1, 0, 1, 1, 0];
    expect(ignored([], hits).toSummary().mcdc).toEqual({
      total: 3,
      covered: 1,
      skipped: 0,
      pct: 33.33,
    });
    expect(ignored([2], hits).toSummary().mcdc).toEqual({
      total: 2,
      covered: 1,
      skipped: 1,
      pct: 50,
    });
    expect(ignored([0, 2], hits).toSummary().mcdc).toEqual({
      total: 1,
      covered: 1,
      skipped: 2,
      pct: 100,
    });
    // an ignored condition that has an independence pair is not counted either
    expect(ignored([1], hits).toSummary().mcdc).toEqual({
      total: 2,
      covered: 0,
      skipped: 1,
      pct: 0,
    });
    // the independence pairs of the other conditions are not affected
    expect(ignored([2], hits).getIndependencePairs()).toEqual({ 0: [null, [0, 2], null] });
  });

  it("keeps the ignored conditions when merging", () => {
    const cov = () =>
      coverage({
        decisionMap: { 0: { ...decision(1, AND), ignored: [1] } },
        d: { 0: [1, 0, 1] },
      });
    const merged = cov();
    merged.merge(cov());

    expect(merged.decisionMap![0].ignored).toEqual([1]);
    expect(merged.d).toEqual({ 0: [2, 0, 2] });
    expect(merged.toSummary().mcdc).toEqual({ total: 1, covered: 1, skipped: 1, pct: 100 });
  });

  it("is 100% without decisions", () => {
    expect(coverage({ decisionMap: {}, d: {} }).toSummary().mcdc).toEqual({
      total: 0,
      covered: 0,
      skipped: 0,
      pct: 100,
    });
  });

  it("is only present in summaries with MC/DC data", () => {
    expect(new CoverageSummary().mcdc).toBeUndefined();
    expect(new CoverageSummary().toJSON()).not.toHaveProperty("mcdc");

    const summary = createCoverageSummary();
    summary.merge(coverage({}).toSummary());
    expect(summary.mcdc).toBeUndefined();

    summary.merge(cov().toSummary());
    summary.merge(coverage({}).toSummary());
    summary.merge(cov().toSummary());
    expect(summary.mcdc).toEqual({ total: 10, covered: 4, skipped: 0, pct: 40 });
  });

  it("is summed over the files of a coverage map", () => {
    const map = createCoverageMap({});
    map.addFileCoverage(cov());
    map.addFileCoverage(coverage({ path: "/b.js" }));
    map.addFileCoverage(
      coverage({ path: "/c.js", decisionMap: { 0: decision(1, OR) }, d: { 0: [1, 0, 1] } }),
    );
    expect(map.getCoverageSummary().mcdc).toEqual({
      total: 7,
      covered: 3,
      skipped: 0,
      pct: 42.85,
    });
  });

  it("counts the conditions covered by merged hits", () => {
    const run = (hits: number[]) =>
      coverage({ decisionMap: { 0: decision(1, CAN_ACCESS) }, d: { 0: hits } });

    // neither run has an independence pair alone
    const a = run([0, 0, 1, 0, 0]);
    expect(a.toSummary().mcdc).toMatchObject({ total: 3, covered: 0 });
    a.merge(run([0, 1, 0, 0, 0]));
    expect(a.toSummary().mcdc).toMatchObject({ total: 3, covered: 1 });

    a.merge(run([1, 0, 0, 0, 1]));
    expect(a.getIndependencePairs()).toEqual({
      0: [
        [0, 4],
        [0, 2],
        [1, 2],
      ],
    });
    expect(a.toSummary().mcdc).toMatchObject({ total: 3, covered: 3 });
  });
});
