import fs from "node:fs";
import { createRequire } from "node:module";

import * as istanbulLibCoverage from "@vitest/istanbul-lib-coverage";
import { describe, expect, it, should } from "vitest";

import annotator, { customEscape, title } from "../../../src/reports/html/annotator";

const require = createRequire(import.meta.url);

should();

function getFixture(fixtureName: string) {
  const fileCoverage = istanbulLibCoverage.createFileCoverage("foo.js");
  fileCoverage.data = require("../fixtures/" + fixtureName + ".json");
  return fileCoverage;
}

describe("annotator", () => {
  describe("annotateSourceCode", () => {
    // see: https://github.com/istanbuljs/istanbul-reports/pull/10
    it("handles structuredText missing entry for startLine", () => {
      const annotated = annotator(getFixture("github-10"), {
        getSource() {
          return "";
        },
      });
      (annotated.annotatedCode[0] as any).should.not.match(/Cannot read property/);
    });

    // see: https://github.com/istanbuljs/istanbul-reports/pull/11
    it("handles missing branch meta information", () => {
      const annotated = annotator(getFixture("github-11"), {
        getSource() {
          return fs.readFileSync("index.js", "utf-8");
        },
      });
      (annotated.annotatedCode[0] as any).should.not.match(/Cannot read property/);
    });

    // see: https://github.com/istanbuljs/istanbuljs/pull/80
    it("handles statement meta information with end column less than start column", () => {
      const annotated = annotator(getFixture("github-80a"), {
        getSource() {
          return '  var test = "test";';
        },
      });
      (annotated.annotatedCode[0] as any).should.equal(
        '<span class="cstat-no" title="statement not covered" >  var test = "test";</span>',
      );
    });

    // see: https://github.com/istanbuljs/istanbuljs/pull/80
    it("handles function meta information with end column less than start column", () => {
      const annotated = annotator(getFixture("github-80b"), {
        getSource() {
          return "  function test () {};";
        },
      });
      (annotated.annotatedCode[0] as any).should.equal(
        '<span class="fstat-no" title="function not covered" >  function test () {};</span>',
      );
    });

    // see: https://github.com/istanbuljs/istanbuljs/pull/80
    it("handles branch meta information with end column less than start column", () => {
      const annotated = annotator(getFixture("github-80c"), {
        getSource() {
          return "if (cond1 && cond2) {";
        },
      });
      (annotated.annotatedCode[0] as any).should.equal(
        'if (cond1 &amp;&amp; <span class="branch-0 cbranch-no" title="branch not covered" >cond2) {</span>',
      );
    });

    // see: https://github.com/istanbuljs/istanbuljs/pull/322
    it("handles fnMap with missing decl", () => {
      const annotated = annotator(getFixture("github-322"), {
        getSource() {
          return "  function test () {};";
        },
      });
      (annotated.annotatedCode[0] as any).should.equal(
        '<span class="fstat-no" title="function not covered" >  function test () {};</span>',
      );
    });

    // see: https://github.com/istanbuljs/istanbuljs/issues/649
    it("handles implicit else branches", () => {
      const annotated = annotator(getFixture("github-649"), {
        getSource() {
          return `exports.testy = function () {
                        let a = 0;

                        if (!a) {
                          a = 3;
                        }

                        return a;
                    };`;
        },
      });
      (annotated.annotatedCode[3] as any).should.equal(
        '    <span class="missing-if-branch" title="else path not taken" >E</span>                    if (!a) {',
      );
    });

    it("says ignored code is ignored, not uncovered", () => {
      const fileCoverage = istanbulLibCoverage.createFileCoverage({
        path: "foo.js",
        statementMap: {
          0: { start: { line: 1, column: 0 }, end: { line: 1, column: 14 }, skip: true },
        },
        s: { 0: 0 },
        fnMap: {
          0: {
            name: "f",
            decl: { start: { line: 2, column: 9 }, end: { line: 2, column: 9 } },
            loc: { start: { line: 2, column: 0 }, end: { line: 2, column: 15 } },
            line: 2,
            skip: true,
          },
        },
        f: { 0: 0 },
        branchMap: {
          0: {
            type: "if",
            loc: { start: { line: 3, column: 0 }, end: { line: 3, column: 10 } },
            locations: [
              { start: { line: 3, column: 0 }, end: { line: 3, column: 10 }, skip: true },
              { start: { line: 3, column: 0 }, end: { line: 3, column: 10 } },
            ],
            line: 3,
          },
          1: {
            type: "cond-expr",
            loc: { start: { line: 4, column: 0 }, end: { line: 4, column: 9 } },
            locations: [
              { start: { line: 4, column: 4 }, end: { line: 4, column: 4 } },
              { start: { line: 4, column: 8 }, end: { line: 4, column: 8 }, skip: true },
            ],
            line: 4,
          },
        },
        b: { 0: [0, 1], 1: [1, 0] },
      } as any);
      const annotated = annotator(fileCoverage, {
        getSource() {
          return ["debug(items);", "function f() {}", "if (a) {}", "a ? b : c"].join("\n");
        },
      });

      expect(annotated.annotatedCode).toEqual([
        '<span class="cstat-skip" title="statement is ignored" >debug(items);</span>',
        'function <span class="fstat-skip" title="function is ignored" >f</span>() {}',
        '<span class="skip-if-branch" title="if path is ignored" >I</span>if (a) {}',
        'a ? b : <span class="branch-1 cbranch-skip" title="branch is ignored" >c</span>',
      ]);
    });

    it("HTML-escapes tooltips once", () => {
      expect(customEscape(title(`<b> & "c" 'd'`))).toBe(
        ' title="&lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;" ',
      );
    });
  });
});
