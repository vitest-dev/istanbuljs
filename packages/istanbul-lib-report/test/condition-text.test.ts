import { describe, expect, it } from "vitest";

import { conditionEnd } from "../src/condition-text";

// the text of the condition from `start` to `end` of `line`, without the code after it
const text = (line: string, start: number, end = Infinity) =>
  line.slice(start, conditionEnd(line, start, end));

describe("conditionEnd", () => {
  it("leaves out the operators, separators and brackets after a condition", () => {
    expect(text("a! && b!", 0, 6)).toBe("a!");
    expect(text("x || b!) && c", 5, 12)).toBe("b!");
    expect(text("b! && c!;", 6)).toBe("c!");
    expect(text("f(a && b!, b || a)", 7, 11)).toBe("b!");
    expect(text("a && (b as boolean)", 0, 6)).toBe("a");
    expect(text("a && [...b].length", 0, 6)).toBe("a");
    expect(text("a ? b : c", 0, 4)).toBe("a");
    expect(text("a /* c1 */ && /* c2 */ b", 0, 23)).toBe("a");
    expect(text("a && // why", 0)).toBe("a");
  });

  it("keeps the brackets that are part of the condition", () => {
    expect(text("a && f(b) && c", 5, 13)).toBe("f(b)");
    expect(text("a && (b ?? 0) > 1;", 5)).toBe("(b ?? 0) > 1");
    expect(text('a && b(")");', 5)).toBe('b(")")');
    expect(text("a && b[']'];", 5)).toBe("b[']']");
    expect(text("a && b === 'http://x';", 5)).toBe("b === 'http://x'");
    expect(text("a && b === '/* c */';", 5)).toBe("b === '/* c */'");
  });

  it("keeps the end when nothing would be left", () => {
    expect(text("a && (", 5)).toBe("(");
    expect(text("  ", 1, 2)).toBe(" ");
  });
});
