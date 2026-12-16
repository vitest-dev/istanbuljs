const CLOSING = { ")": "(", "]": "[", "}": "{" } as const;

// the string literals of a line, which can have brackets that are not code
const STRING_RE = /(["'`])(?:\\.|(?!\1)[^\\])*\1/g;

/**
 * The end column of a condition of an MC/DC decision on `line`, without the code after it.
 * The location of a condition that was remapped through a source map that maps only the
 * starts of tokens ends at the next token, e.g. `a! && ` of `a! && b!` or `c!;` of
 * `b! && c!;`, or `a && (` of `a && (b as boolean)`. A condition never ends with a comment, a
 * logical operator, a separator, an opening bracket or a closing bracket that it doesn't open.
 *
 * @param line - the source line of the start of the condition
 * @param start - the start column of the condition
 * @param end - the exclusive end column of the condition, past the line for the rest of it
 */
export function conditionEnd(line: string, start: number, end: number): number {
  let current = Math.min(end, line.length);
  let previous: number;

  do {
    previous = current;
    const text = line.slice(start, current);
    const trimmed = text.trimEnd();
    // the strings blanked out, so that they keep their length
    const code = text.replace(STRING_RE, (string) => " ".repeat(string.length));
    const comment = /(?:\/\*(?:(?!\*\/).)*\*\/|\/\/.*)$/.exec(code);

    if (trimmed.length < text.length) {
      current = start + trimmed.length;
    } else if (comment) {
      current -= comment[0].length;
    } else if (/(?:&&|\|\|)$/.test(text)) {
      current -= 2;
    } else if (/[;,?:([{]$/.test(text)) {
      current -= 1;
    } else {
      const last = text[text.length - 1];
      if (last in CLOSING) {
        const opening = CLOSING[last as keyof typeof CLOSING];
        if (code.split(last).length > code.split(opening).length) {
          current -= 1;
        }
      }
    }
  } while (current !== previous && current > start);

  // nothing is left of a condition that starts at the end of the line, or at code that's
  // not part of it
  return current > start ? current : end;
}
