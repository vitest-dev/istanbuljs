/*
 Copyright 2012-2015, Yahoo Inc.
 Copyrights licensed under the New BSD License. See the accompanying LICENSE file for terms.
 */
import type { FileCoverage, FunctionMapping, Range } from "@vitest/istanbul-lib-coverage";

import InsertionText from "./insertion-text";
import { annotateDecisions } from "./mcdc";

const lt = "\u0001";
const gt = "\u0002";
// stands for an `&` that `customEscape` must keep, since it starts an entity already escaped
const amp = "\u0003";
const RE_LT = /</g;
const RE_GT = />/g;
const RE_AMP = /&/g;
// eslint-disable-next-line
var RE_lt = /\u0001/g;
// eslint-disable-next-line
var RE_gt = /\u0002/g;
// eslint-disable-next-line
var RE_amp = /\u0003/g;
const RE_ATTR_SPECIAL = /[&<>"']/g;
const ATTR_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** allows the optional `skip` marker some instrumenters place on metadata */
type MaybeSkipped<T> = T & { skip?: boolean };

/** a single line of source text being annotated */
interface StructuredTextItem {
  line: number;
  covered: string | null;
  hits: number;
  text: InsertionText;
}

/** an object that can look up source code for a file path */
export interface SourceStore {
  getSource(filePath: string): string;
}

/** per-line coverage info as rendered in the detail view */
export interface LineCoverageInfo {
  covered: string | null;
  hits: number | string;
}

/** the annotated source data consumed by the html report's detail template */
export interface AnnotatedData {
  annotatedCode: string[];
  lineCoverage: LineCoverageInfo[];
  maxLines: number;
}

/**
 * The tooltip of an annotation. The report's `tooltip.js` turns it into a popover that opens on
 * click, keeping the native `title` only for viewers without JavaScript.
 */
export function title(str: string): string {
  const escaped = String(str).replace(RE_ATTR_SPECIAL, (c) => ATTR_ENTITIES[c]);
  return ' title="' + escaped.replace(RE_AMP, amp) + '" ';
}

/** HTML-escapes annotated code, turning the placeholders of its tags back into the tags */
export function customEscape(text: string): string {
  text = String(text);
  return text
    .replace(RE_AMP, "&amp;")
    .replace(RE_LT, "&lt;")
    .replace(RE_GT, "&gt;")
    .replace(RE_lt, "<")
    .replace(RE_gt, ">")
    .replace(RE_amp, "&");
}

function annotateLines(fileCoverage: FileCoverage, structuredText: StructuredTextItem[]): void {
  const lineStats = fileCoverage.getLineCoverage();
  if (!lineStats) {
    return;
  }
  Object.entries(lineStats).forEach(([lineNumber, count]) => {
    const item = structuredText[lineNumber as unknown as number];
    if (item) {
      item.covered = count > 0 ? "yes" : "no";
      item.hits = count;
    }
  });
}

function annotateStatements(
  fileCoverage: FileCoverage,
  structuredText: StructuredTextItem[],
): void {
  const statementStats = fileCoverage.s;
  const statementMeta = fileCoverage.statementMap;
  Object.entries(statementStats).forEach(([stName, count]) => {
    const meta = statementMeta[stName] as MaybeSkipped<Range>;
    const type = count > 0 ? "yes" : "no";
    const startCol = meta.start.column;
    let endCol = meta.end.column + 1;
    const startLine = meta.start.line;
    const endLine = meta.end.line;
    const openSpan =
      lt +
      'span class="' +
      (meta.skip ? "cstat-skip" : "cstat-no") +
      '"' +
      title(meta.skip ? "statement is ignored" : "statement not covered") +
      gt;
    const closeSpan = lt + "/span" + gt;
    let text;

    if (type === "no" && structuredText[startLine]) {
      if (endLine !== startLine) {
        endCol = structuredText[startLine].text.originalLength();
      }
      text = structuredText[startLine].text;
      text.wrap(startCol, openSpan, startCol < endCol ? endCol : text.originalLength(), closeSpan);
    }
  });
}

function annotateFunctions(fileCoverage: FileCoverage, structuredText: StructuredTextItem[]): void {
  const fnStats = fileCoverage.f;
  const fnMeta = fileCoverage.fnMap;
  if (!fnStats) {
    return;
  }
  Object.entries(fnStats).forEach(([fName, count]) => {
    const meta = fnMeta[fName] as MaybeSkipped<FunctionMapping>;
    const type = count > 0 ? "yes" : "no";
    // Some versions of the instrumenter in the wild populate 'func'
    // but not 'decl':
    const decl = meta.decl || meta.loc;
    const startCol = decl.start.column;
    let endCol = decl.end.column + 1;
    const startLine = decl.start.line;
    const endLine = decl.end.line;
    const openSpan =
      lt +
      'span class="' +
      (meta.skip ? "fstat-skip" : "fstat-no") +
      '"' +
      title(meta.skip ? "function is ignored" : "function not covered") +
      gt;
    const closeSpan = lt + "/span" + gt;
    let text;

    if (type === "no" && structuredText[startLine]) {
      if (endLine !== startLine) {
        endCol = structuredText[startLine].text.originalLength();
      }
      text = structuredText[startLine].text;
      text.wrap(startCol, openSpan, startCol < endCol ? endCol : text.originalLength(), closeSpan);
    }
  });
}

function annotateBranches(fileCoverage: FileCoverage, structuredText: StructuredTextItem[]): void {
  const branchStats = fileCoverage.b;
  const branchMeta = fileCoverage.branchMap;
  if (!branchStats) {
    return;
  }

  Object.entries(branchStats).forEach(([branchName, branchArray]) => {
    const sumCount = branchArray.reduce((p, n) => p + n, 0);
    const metaArray = branchMeta[branchName].locations;
    let i: number;
    let count: number;
    let meta: MaybeSkipped<Range>;
    let startCol: number;
    let endCol: number;
    let startLine: number | undefined;
    let endLine: number | undefined;
    let openSpan: string;
    let closeSpan: string;
    let text: InsertionText;

    // only highlight if partial branches are missing or if there is a
    // single uncovered branch.
    if (sumCount > 0 || (sumCount === 0 && branchArray.length === 1)) {
      // Need to recover the metaArray placeholder item to count an implicit else
      if (
        // Check if the branch is a conditional if branch.
        branchMeta[branchName].type === "if" &&
        // Check if the branch has an implicit else.
        branchArray.length === 2 &&
        // Check if the implicit else branch is unaccounted for.
        metaArray.length === 1 &&
        // Check if the implicit else branch is uncovered.
        branchArray[1] === 0
      ) {
        metaArray[1] = {
          start: {},
          end: {},
        } as Range;
      }

      for (i = 0; i < branchArray.length && i < metaArray.length; i += 1) {
        count = branchArray[i];
        meta = metaArray[i];
        startCol = meta.start.column;
        endCol = meta.end.column + 1;
        startLine = meta.start.line;
        endLine = meta.end.line;
        openSpan =
          lt +
          'span class="branch-' +
          i +
          " " +
          (meta.skip ? "cbranch-skip" : "cbranch-no") +
          '"' +
          title(meta.skip ? "branch is ignored" : "branch not covered") +
          gt;
        closeSpan = lt + "/span" + gt;

        // If the branch is an implicit else from an if statement,
        // then the coverage report won't show a statistic.
        // Therefore, the previous branch will be used to report that
        // there is no coverage on that implicit branch.
        if (count === 0 && startLine === undefined && branchMeta[branchName].type === "if") {
          const prevMeta = metaArray[i - 1];
          startCol = prevMeta.start.column;
          endCol = prevMeta.end.column + 1;
          startLine = prevMeta.start.line;
          endLine = prevMeta.end.line;
        }

        if (count === 0 && structuredText[startLine as number]) {
          //skip branches taken
          if (endLine !== startLine) {
            endCol = structuredText[startLine as number].text.originalLength();
          }
          text = structuredText[startLine as number].text;
          if (branchMeta[branchName].type === "if") {
            // 'if' is a special case
            // since the else branch might not be visible, being nonexistent
            text.insertAt(
              startCol,
              lt +
                'span class="' +
                (meta.skip ? "skip-if-branch" : "missing-if-branch") +
                '"' +
                title(
                  (i === 0 ? "if" : "else") + (meta.skip ? " path is ignored" : " path not taken"),
                ) +
                gt +
                (i === 0 ? "I" : "E") +
                lt +
                "/span" +
                gt,
              true,
              false,
            );
          } else {
            text.wrap(
              startCol,
              openSpan,
              startCol < endCol ? endCol : text.originalLength(),
              closeSpan,
            );
          }
        }
      }
    }
  });
}

function annotateSourceCode(fileCoverage: FileCoverage, sourceStore: SourceStore): AnnotatedData {
  let codeArray: string[];
  let lineCoverageArray: LineCoverageInfo[];
  try {
    const sourceText = sourceStore.getSource(fileCoverage.path);
    const code = sourceText.split(/(?:\r?\n)|\r/);
    let count = 0;
    const structured: StructuredTextItem[] = code.map((str) => {
      count += 1;
      return {
        line: count,
        covered: "neutral",
        hits: 0,
        text: new InsertionText(str, true),
      };
    });
    structured.unshift({
      line: 0,
      covered: null,
      text: new InsertionText(""),
    } as StructuredTextItem);
    annotateLines(fileCoverage, structured);
    //note: order is important, since statements typically result in spanning the whole line and doing branches late
    //causes mismatched tags. Conditions are the innermost ranges, inserted inside the others.
    annotateBranches(fileCoverage, structured);
    annotateFunctions(fileCoverage, structured);
    annotateStatements(fileCoverage, structured);
    annotateDecisions(fileCoverage, structured, code, {
      open: (className, description) => lt + `span class="${className}"` + title(description) + gt,
      close: lt + "/span" + gt,
    });
    structured.shift();

    codeArray = structured.map((item) => customEscape(item.text.toString()) || "&nbsp;");

    lineCoverageArray = structured.map((item) => ({
      covered: item.covered,
      hits: item.hits > 0 ? item.hits + "x" : "&nbsp;",
    }));

    return {
      annotatedCode: codeArray,
      lineCoverage: lineCoverageArray,
      maxLines: structured.length,
    };
  } catch (ex) {
    codeArray = [(ex as Error).message];
    lineCoverageArray = [{ covered: "no", hits: 0 }];
    String((ex as Error).stack || "")
      .split(/\r?\n/)
      .forEach((line) => {
        codeArray.push(line);
        lineCoverageArray.push({ covered: "no", hits: 0 });
      });
    return {
      annotatedCode: codeArray,
      lineCoverage: lineCoverageArray,
      maxLines: codeArray.length,
    };
  }
}

export default annotateSourceCode;
