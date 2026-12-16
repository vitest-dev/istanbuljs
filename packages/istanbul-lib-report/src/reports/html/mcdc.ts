import { isIndependencePair } from "@vitest/istanbul-lib-coverage";
import type { DecisionMapping, FileCoverage } from "@vitest/istanbul-lib-coverage";

import { conditionEnd } from "../../condition-text";
import type InsertionText from "./insertion-text";

/** a line of the source text being annotated, see `annotateSourceCode` */
interface AnnotatedLine {
  text: InsertionText;
}

/** the tags of the annotations, in the markers of `annotateSourceCode` */
interface Markup {
  open(className: string, description: string): string;
  close: string;
}

/** the underline of a condition, from `start` to the exclusive `end` column of `line` */
interface ConditionSpan {
  line: number;
  start: number;
  end: number;
  tag: string;
}

/** describes the test vectors a condition without an independence pair is missing */
function missingVectors(decision: DecisionMapping, hits: number[], condition: number): string {
  const { vectors } = decision;
  const missing = new Set<string>();
  let fallback: string | undefined;

  vectors.forEach((falsy, f) => {
    vectors.forEach((truthy, t) => {
      if (!isIndependencePair(decision, f, t, condition)) return;

      // prefer the vectors that pair with one that was already hit
      if (hits[f] > 0) missing.add(truthy);
      else if (hits[t] > 0) missing.add(falsy);
      else fallback ??= `${falsy} and ${truthy}`;
    });
  });

  if (missing.size > 0) return `missing test vector ${[...missing].join(" or ")}`;
  return fallback ? `missing test vectors ${fallback}` : "no independence pair is possible";
}

/**
 * underlines the MC/DC conditions that have no independence pair, and the ignored ones.
 * `structuredText` is indexed by line number, `lines` are the lines of the source.
 */
export function annotateDecisions(
  fileCoverage: FileCoverage,
  structuredText: AnnotatedLine[],
  lines: string[],
  markup: Markup,
): void {
  const decisionMeta = fileCoverage.decisionMap;
  const hits = fileCoverage.d;
  if (!decisionMeta || !hits) {
    return;
  }
  const pairs = fileCoverage.getIndependencePairs();
  const spans: ConditionSpan[] = [];

  Object.entries(decisionMeta).forEach(([name, decision]) => {
    const { conditions } = decision;

    conditions.forEach((meta, i) => {
      // an ignored condition is not missing a pair, even when it has none
      const isIgnored = decision.ignored?.includes(i);
      if ((!isIgnored && pairs[name][i]) || !structuredText[meta.start.line]) {
        return;
      }
      const startCol = meta.start.column;
      const text = structuredText[meta.start.line].text;
      // the end column is exclusive, unlike the `+ 1` of the other annotations an underline
      // would show the extra character
      let endCol =
        meta.end.line === meta.start.line && meta.end.column !== null
          ? meta.end.column
          : text.originalLength();
      // A remapped condition can end where the next one starts, e.g. `a! && ` of `a! && b!`,
      // which would put the underline of the next one in this one
      const next = conditions[i + 1];
      if (next && next.start.line === meta.start.line && next.start.column <= endCol) {
        endCol = conditionEnd(lines[meta.start.line - 1], startCol, next.start.column);
      }
      const description = isIgnored
        ? `condition ${i + 1} of ${conditions.length} is ignored for MC/DC`
        : `condition ${i + 1} of ${conditions.length} has no MC/DC independence pair, ` +
          missingVectors(decision, hits[name] ?? [], i) +
          " (T: truthy, F: falsy, -: not evaluated, for each condition)";
      spans.push({
        line: meta.start.line,
        start: startCol,
        end: startCol < endCol ? endCol : text.originalLength(),
        tag: markup.open(isIgnored ? "cmcdc-skip" : "cmcdc-no", description),
      });
    });
  });

  insertSpans(structuredText, spans, markup.close);
}

/**
 * Inserts the tags of the condition spans, after the tags of the other annotations. The
 * conditions are the innermost spans: at the same column, their ends come before the other
 * tags, and their starts after them. Each end is inserted before the tags already at its
 * column, and each start after them.
 *
 * Spans of conditions and decisions can also touch each other, e.g. `a! && ` and `b!` of
 * remapped `a! && b!`, or `b!, ` and `b` of `f(a && b!, b || a)`, and nest, e.g. in
 * `f(a && b) || c`. The ends come before the starts, the inner ones closest to the column.
 * The underlines start at the conditions, not at the indentation before them.
 */
function insertSpans(structuredText: AnnotatedLine[], spans: ConditionSpan[], close: string): void {
  const tags = spans.flatMap((span, index) => {
    const length = span.end - span.start;
    return [
      { line: span.line, column: span.start, text: span.tag, isEnd: false, length, index },
      { line: span.line, column: span.end, text: close, isEnd: true, length, index },
    ];
  });

  // the order of the tags at the same column: the ends of the inner spans first, then the
  // starts of the outer spans first
  tags.sort((a, b) => {
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    if (a.isEnd !== b.isEnd) return a.isEnd ? -1 : 1;
    if (a.length !== b.length) return a.isEnd ? a.length - b.length : b.length - a.length;
    return a.isEnd ? b.index - a.index : a.index - b.index;
  });

  // the ends are inserted before the earlier tags, so in the reverse order
  for (let i = tags.length - 1; i >= 0; i--) {
    const { line, column, text, isEnd } = tags[i];
    if (isEnd) structuredText[line].text.insertAt(column, text, true, false);
  }
  for (const { line, column, text, isEnd } of tags) {
    if (!isEnd) structuredText[line].text.insertAt(column, text, false, false);
  }
}
