/*
 Copyright 2012-2015, Yahoo Inc.
 Copyrights licensed under the New BSD License. See the accompanying LICENSE file for terms.
 */
import path from "node:path";

import type { FileCoverage, Range } from "@vitest/istanbul-lib-coverage";

import type { ContentWriter, Context, ReportNode } from "../../index";
import ReportBase from "../../report-base";

/** options accepted by {@link LcovOnlyReport} */
export interface LcovOnlyOptions {
  /** the file to write the report to, defaults to `lcov.info` */
  file?: string;
  /** the project root used to relativize file paths, defaults to `process.cwd()` */
  projectRoot?: string;
}

class LcovOnlyReport extends ReportBase {
  declare file: string;
  declare projectRoot: string;
  declare contentWriter: ContentWriter | null;

  constructor(opts?: LcovOnlyOptions) {
    super();
    opts = opts || {};
    this.file = opts.file || "lcov.info";
    this.projectRoot = opts.projectRoot || process.cwd();
    this.contentWriter = null;
  }

  onStart(root: ReportNode, context: Context): void {
    this.contentWriter = context.writer.writeFile(this.file);
  }

  onDetail(node: ReportNode, context: Context): void {
    const fc = node.getFileCoverage();
    const writer = this.contentWriter!;
    const functions = fc.f;
    const functionMap = fc.fnMap;
    const lines = fc.getLineCoverage();
    const branches = fc.b;
    const branchMap = fc.branchMap;
    const summary = node.getCoverageSummary()!;

    writer.println("TN:");
    const fileName = path.relative(this.projectRoot, fc.path);
    writer.println("SF:" + fileName);

    Object.values(functionMap).forEach((meta) => {
      // Some versions of the instrumenter in the wild populate 'loc'
      // but not 'decl':
      const decl = meta.decl || meta.loc;
      writer.println("FN:" + [decl.start.line, meta.name].join(","));
    });
    writer.println("FNF:" + summary.functions.total);
    writer.println("FNH:" + summary.functions.covered);

    Object.entries(functionMap).forEach(([key, meta]) => {
      const stats = functions[key];
      writer.println("FNDA:" + [stats, meta.name].join(","));
    });

    Object.entries(lines).forEach((entry) => {
      writer.println("DA:" + entry.join(","));
    });
    writer.println("LF:" + summary.lines.total);
    writer.println("LH:" + summary.lines.covered);

    Object.entries(branches).forEach(([key, branchArray]) => {
      const meta = branchMap[key];
      if (meta) {
        const { line } = meta.loc.start;
        branchArray.forEach((b, i) => {
          writer.println("BRDA:" + [line, key, i, b].join(","));
        });
      } else {
        console.warn("Missing coverage entries in", fileName, key);
      }
    });
    writer.println("BRF:" + summary.branches.total);
    writer.println("BRH:" + summary.branches.covered);

    if (fc.decisionMap) {
      const { found, hit } = writeMcdc(writer, fc, context);
      writer.println("MCF:" + found);
      writer.println("MCH:" + hit);
    }
    writer.println("end_of_record");
  }

  onEnd(): void {
    this.contentWriter!.close();
  }
}

/**
 * writes the `MCDC` records of LCOV 2.2 and later, and returns the number of records and
 * the sensitized ones. Both senses of a condition are sensitized when the condition has an
 * independence pair.
 *
 * The ignored conditions are written like the other ones. A group must have a record for
 * each of its conditions, and LCOV before 2.5 can't parse the flag of unreachable ones.
 */
function writeMcdc(
  writer: ContentWriter,
  fc: FileCoverage,
  context: Context,
): { found: number; hit: number } {
  const pairs = fc.getIndependencePairs();
  const hits = fc.d!;
  const expression = expressionReader(fc, context);
  const groups = new Set<string>();
  let found = 0;
  let hit = 0;

  Object.entries(fc.decisionMap!).forEach(([key, decision]) => {
    const { line } = decision.loc.start;
    const size = decision.conditions.length;

    // The line and condition count identify a decision. LCOV rejects a second decision
    // with the same ones, e.g. both of `(a && b) ? (c || d) : e`, so it is left out.
    if (groups.has(`${line},${size}`)) return;
    groups.add(`${line},${size}`);

    decision.conditions.forEach((loc, i) => {
      const pair = pairs[key][i];
      const text = expression(loc, i);
      // the hits of the vectors in which the condition is truthy and falsy
      const taken = { t: pair ? hits[key][pair[1]] : 0, f: pair ? hits[key][pair[0]] : 0 };

      (["t", "f"] as const).forEach((sense) => {
        writer.println("MCDC:" + [line, size, sense, taken[sense], i, text].join(","));
        found += 1;
        if (taken[sense] > 0) hit += 1;
      });
    });
  });

  return { found, hit };
}

/** reads the source of conditions, for the `expression` of `MCDC` records */
function expressionReader(
  fc: FileCoverage,
  context: Context,
): (loc: Range, index: number) => string {
  let lines: string[] | null = null;
  try {
    lines = context.getSource(fc.path).split(/(?:\r?\n)|\r/);
  } catch {
    // the expressions are only descriptions, the source is not required
  }

  return (loc, index) => {
    const line = lines?.[loc.start.line - 1];
    const text =
      line !== undefined && loc.start.line === loc.end.line
        ? line.slice(loc.start.column, loc.end.column).trim()
        : "";
    return text || `condition ${index + 1}`;
  };
}

export default LcovOnlyReport;
