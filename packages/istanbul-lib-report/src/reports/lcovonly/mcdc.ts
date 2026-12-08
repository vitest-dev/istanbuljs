import type { FileCoverage, Range } from "@vitest/istanbul-lib-coverage";

import { conditionEnd } from "../../condition-text";
import type { ContentWriter, Context } from "../../index";

/**
 * writes the `MCDC` records of LCOV 2.2 and later, and returns the number of records and
 * the sensitized ones. Both senses of a condition are sensitized when the condition has an
 * independence pair.
 *
 * The ignored conditions are written like the other ones. A group must have a record for
 * each of its conditions, and LCOV before 2.5 can't parse the flag of unreachable ones.
 */
export function writeMcdc(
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

  // LCOV needs the records of a line together, but merged coverage can have the decisions
  // of a line apart, so they are written in the order of their lines
  const decisions = Object.entries(fc.decisionMap!).sort(
    ([, x], [, y]) => x.loc.start.line - y.loc.start.line,
  );

  decisions.forEach(([key, decision]) => {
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
  // read on the first condition, most files have no decisions
  let lines: string[] | null | undefined;
  const readLines = (): string[] | null => {
    if (lines === undefined) {
      try {
        lines = context.getSource(fc.path).split(/(?:\r?\n)|\r/);
      } catch {
        // the expressions are only descriptions, the source is not required
        lines = null;
      }
    }
    return lines;
  };

  return (loc, index) => {
    const line = readLines()?.[loc.start.line - 1];
    const text =
      line !== undefined && loc.start.line === loc.end.line
        ? // the end column is `null` instead of `Infinity` in coverage read from JSON
          line
            .slice(
              loc.start.column,
              conditionEnd(line, loc.start.column, loc.end.column ?? Infinity),
            )
            .trim()
        : "";
    return text || `condition ${index + 1}`;
  };
}
