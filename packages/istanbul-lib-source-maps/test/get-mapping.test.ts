import { TraceMap } from "@jridgewell/trace-mapping";
import type { EncodedSourceMap } from "@jridgewell/trace-mapping";
import { describe, expect, it } from "vitest";

import getMapping from "../src/get-mapping";

// `file.ts` transformed by OXC, its source map maps only the starts of the tokens
const original = `interface Props {
  wide?: boolean
  narrow?: boolean
}

export function className(props: Props, isDesktop: boolean) {
  return (props.wide || isDesktop) && !props.narrow && 'ds--wide'
}

export const spaced = sum(  1,  2  )
`;
const generated = `export function className(props, isDesktop) {
\treturn (props.wide || isDesktop) && !props.narrow && "ds--wide";
}
export const spaced = sum(1, 2);
`;
const sourceMap: EncodedSourceMap = {
  version: 3,
  file: "file.js",
  sources: ["file.ts"],
  sourcesContent: [original],
  names: [],
  mappings:
    "AAKA,OAAO,SAAS,UAAU,OAAc,WAAoB;CAC1D,QAAQ,MAAM,QAAQ,cAAc,CAAC,MAAM,UAAU;AACvD;AAEA,OAAO,MAAM,SAAS,IAAM,GAAI,CAAG",
};

// the original code of the generated `text` on the 1-based `line`
function remap(text: string, line: number, map: EncodedSourceMap = sourceMap, code = generated) {
  const column = code.split("\n")[line - 1].indexOf(text);
  expect(column).toBeGreaterThanOrEqual(0);
  const mapping = getMapping(
    new TraceMap(map),
    { start: { line, column }, end: { line, column: column + text.length } },
    "/file.ts",
  );
  expect(mapping).not.toBeNull();
  const { start, end } = mapping!.loc;
  expect(start.line).toBe(end.line);
  const content = map.sourcesContent?.[0] ?? original;
  return content.split("\n")[start.line - 1].slice(start.column, end.column);
}

describe("getMapping", () => {
  it("maps the ends of tokens that are followed by unmapped code", () => {
    expect(remap("isDesktop", 2)).toBe("isDesktop");
    expect(remap("props.wide", 2)).toBe("props.wide");
    expect(remap("!props.narrow", 2)).toBe("!props.narrow");
    expect(remap("props.wide || isDesktop", 2)).toBe("props.wide || isDesktop");
  });

  it("maps the ends of tokens at the end of the line", () => {
    expect(remap('"ds--wide"', 2)).toBe("'ds--wide'");
    expect(remap('!props.narrow && "ds--wide"', 2)).toBe("!props.narrow && 'ds--wide'");
    expect(remap("sum(1, 2)", 4)).toBe("sum(  1,  2  )");
  });

  it("maps the ends to the next mapping when the generated code has a different length", () => {
    // the original code has spaces in `sum(  1,  2  )`
    expect(remap("2", 4)).toBe("2  ");

    // `call(a)` has a single mapping
    const map: EncodedSourceMap = {
      version: 3,
      sources: ["file.ts"],
      sourcesContent: ["call(  a  )\n"],
      names: [],
      mappings: "AAAA",
    };
    expect(remap("call(a)", 1, map, "call(a)\n")).toBe("call(  a  )");
  });

  it("does not map the ends after the next mapping of the original code", () => {
    // `abcdefgh` has mappings for `a`, `f` and `c`, in that order
    const map: EncodedSourceMap = {
      version: 3,
      sources: ["file.ts"],
      sourcesContent: ["abcdefgh\n"],
      names: [],
      mappings: "AAAA,KAAK,CAAH",
    };
    expect(remap("abcd", 1, map, "abcdefgh\n")).toBe("ab");
  });

  it("does not compare the lengths to a mapping of another line or source", () => {
    // `abcd` is `a  bcd` of the first line, `x` is on another line or in another source
    const otherLine: EncodedSourceMap = {
      version: 3,
      sources: ["file.ts"],
      sourcesContent: ["a  bcd\n    x\n"],
      names: [],
      mappings: "AAAA,IACI",
    };
    expect(remap("abc", 1, otherLine, "abcdx\n")).toBe("a  bcd");

    const otherSource: EncodedSourceMap = {
      version: 3,
      sources: ["file.ts", "other.ts"],
      sourcesContent: ["a  bcd\n", "    x\n"],
      names: [],
      mappings: "AAAA,ICAI",
    };
    expect(remap("abc", 1, otherSource, "abcdx\n")).toBe("a  bcd");
  });

  it("does not map the ends before the start", () => {
    // `b;  a;  c;` is reordered to `a+b;  a;  c;`, `a` maps after `b`
    const map: EncodedSourceMap = {
      version: 3,
      sources: ["file.ts"],
      sourcesContent: ["b;  a;  c;\n"],
      names: [],
      mappings: "AAAI,EAAJ,QAAQ",
    };
    const mapping = getMapping(
      new TraceMap(map),
      { start: { line: 1, column: 0 }, end: { line: 1, column: 4 } },
      "/file.ts",
    );

    expect(mapping?.loc).toEqual({ start: { line: 1, column: 4 }, end: { line: 1, column: 7 } });
  });

  it("does not need the original code", () => {
    const { sourcesContent: _, ...withoutContent } = sourceMap;
    expect(remap("isDesktop", 2, withoutContent)).toBe("isDesktop");
    expect(remap("!props.narrow", 2, withoutContent)).toBe("!props.narrow");
  });
});
