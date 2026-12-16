import { decodedMappings } from "@jridgewell/trace-mapping";
import type { TraceMap } from "@jridgewell/trace-mapping";
import type { Range } from "@vitest/istanbul-lib-coverage";

import getMapping from "./get-mapping";
import type { Mapping } from "./get-mapping";
import * as pathutils from "./pathutils";

/**
 * Determines the original location of the condition of an MC/DC decision. Unlike for the other
 * locations, the start of a condition is never in the code before it, which would show the
 * condition at an operand before it.
 * @param sourceMap the source map
 * @param generatedLocation the location of the condition in the generated code
 * @returns the remapped location Object
 */
export function getConditionMapping(
  sourceMap: TraceMap,
  generatedLocation: Range | null | undefined,
  origFile: string,
): Mapping | null {
  const mapping = getMapping(sourceMap, generatedLocation, origFile);
  if (!mapping || !generatedLocation) {
    return mapping;
  }

  const start = startWithinRange(sourceMap, generatedLocation);
  const { end } = mapping.loc;
  if (
    !start ||
    pathutils.relativeTo(start.source, origFile) !== mapping.source ||
    start.line > end.line ||
    (start.line === end.line && start.column >= end.column)
  ) {
    return mapping;
  }

  return {
    source: mapping.source,
    loc: { start: { line: start.line, column: start.column }, end },
  };
}

/**
 * The original start of a generated range whose first character has no mapping of its own.
 * Source maps that map only the starts of tokens, like the ones of OXC, have no mappings for
 * punctuation, so the start of `(a ?? b) > c` would be found at the code before it, e.g. at
 * `x` of `x && (a ?? b) > c`.
 *
 * Like in `endWithinSegment` of `get-mapping.ts`, the start is found by its offset in the segment before it when
 * the code up to the next segment is copied as is. Otherwise it's the first mapping in the
 * range, e.g. `a` of `(a ?? b) > c`.
 */
function startWithinRange(
  sourceMap: TraceMap,
  { start, end }: Range,
): { source: string; line: number; column: number } | undefined {
  const segments = decodedMappings(sourceMap)[start.line - 1];
  if (!segments) {
    return;
  }

  // the last segment at or before the start
  let index = -1;
  let low = 0;
  let high = segments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (segments[middle][0] <= start.column) {
      index = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  const segment = segments[index];
  if (segment && segment.length !== 1 && segment[0] === start.column) {
    // the start has a mapping of its own
    return;
  }

  const next = segments[index + 1];
  if (
    segment &&
    segment.length !== 1 &&
    next &&
    next.length !== 1 &&
    next[1] === segment[1] &&
    next[2] === segment[2] &&
    next[0] - segment[0] === next[3] - segment[3]
  ) {
    return {
      source: sourceMap.resolvedSources[segment[1]],
      line: segment[2] + 1,
      column: segment[3] + start.column - segment[0],
    };
  }

  for (let i = index + 1; i < segments.length; i++) {
    const candidate = segments[i];
    if (start.line === end.line && candidate[0] >= end.column) {
      return;
    }
    if (candidate.length !== 1) {
      return {
        source: sourceMap.resolvedSources[candidate[1]],
        line: candidate[2] + 1,
        column: candidate[3],
      };
    }
  }
}
