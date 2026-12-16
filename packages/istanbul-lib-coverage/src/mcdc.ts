/*
 * The modified condition/decision coverage (MC/DC) of a file. A decision is covered by its
 * test vectors, the evaluations of its conditions that were hit. A condition is covered when
 * two of them show that it independently affects the outcome, see `isIndependencePair`.
 */
import type { Totals } from "./coverage-summary";
import type { Range } from "./file-coverage";
import percent from "./percent";

/** metadata for a single MC/DC decision in the instrumented source */
export interface DecisionMapping {
  /** location of the whole decision */
  loc: Range;
  /** locations of the conditions of the decision, in evaluation order */
  conditions: Range[];
  /**
   * the test vectors the decision can evaluate, indexed like the hit counts.
   * One character per condition: `T` (truthy), `F` (falsy) or `-` (not evaluated).
   * The outcome of the decision is the value of the last evaluated condition, unless
   * `outcomes` has it.
   */
  vectors: string[];
  /**
   * the outcome of each test vector, `T` or `F`, when it's not the value of the last
   * evaluated condition for all of them. A decision whose value is not used, like the
   * statement `(a || b) && (c || update());`, is true when its last operand is evaluated.
   */
  outcomes?: string[];
  /**
   * indices of the ignored conditions, e.g. the ones with an `istanbul ignore next` hint.
   * They are evaluated and part of the test vectors like the other conditions, but are not
   * counted as covered or uncovered.
   */
  ignored?: number[];
}

/**
 * indices of two hit test vectors that show a condition independently affects the
 * outcome of its decision: the first one where the condition is falsy, the second one
 * where it is truthy
 */
export type IndependencePair = [falsy: number, truthy: number];

const hasUnknownEnd = ({ end }: Range): boolean => end.column === null || end.column === Infinity;

// the ranges of a decision that identify it, in a fixed order
const rangesOf = (decision: DecisionMapping): Range[] => [...decision.conditions, decision.loc];

// Identifies a decision when merging. Different transforms can keep different conditions
// in the same decision range, so the conditions are a part of it. Without the end columns
// it finds the decisions that may be the same one with unresolved ranges.
export const keyFromDecision = (decision: DecisionMapping, endColumns = true): string =>
  [
    ...rangesOf(decision).flatMap((range) => [
      range.start.line,
      range.start.column,
      range.end.line,
      ...(endColumns ? [hasUnknownEnd(range) ? "?" : range.end.column] : []),
    ]),
    decision.ignored?.join(","),
    decision.outcomes?.join(""),
    decision.vectors.join(","),
  ].join("|");

// Any range of a decision can have an unresolved end column, see `resolveUnknownEndColumns`.
// A decision without an exact match gets the end columns it doesn't know from the single
// decision in `others` that has the same vectors, outcomes, ignored conditions, start
// positions and end lines, and no known end column that differs.
export const resolveDecisionEndColumns = (
  decisions: Record<string, DecisionMapping>,
  others: Record<string, DecisionMapping>,
): Record<string, DecisionMapping> => {
  const unresolved = Object.entries(decisions).filter(([, d]) => rangesOf(d).some(hasUnknownEnd));
  if (unresolved.length === 0) return decisions;

  const keys = new Set(Object.values(decisions).map((d) => keyFromDecision(d)));
  const otherKeys = new Set<string>();
  const candidates = new Map<string, DecisionMapping[]>();

  for (const other of Object.values(others)) {
    const key = keyFromDecision(other, false);
    otherKeys.add(keyFromDecision(other));
    candidates.set(key, [...(candidates.get(key) ?? []), other]);
  }

  const resolved = { ...decisions };

  for (const [index, decision] of unresolved) {
    if (otherKeys.has(keyFromDecision(decision))) continue;

    const ranges = rangesOf(decision);
    const matches = (candidates.get(keyFromDecision(decision, false)) ?? []).filter((other) =>
      rangesOf(other).every(
        (range, i) =>
          hasUnknownEnd(range) ||
          hasUnknownEnd(ranges[i]) ||
          range.end.column === ranges[i].end.column,
      ),
    );
    if (matches.length !== 1) continue;

    const fill = (range: Range, other: Range): Range => (hasUnknownEnd(range) ? other : range);
    const filled: DecisionMapping = {
      ...decision,
      loc: fill(decision.loc, matches[0].loc),
      conditions: decision.conditions.map((range, i) => fill(range, matches[0].conditions[i])),
    };
    const key = keyFromDecision(filled);

    // another decision of this side can already be the resolved one
    if (!keys.has(key)) {
      keys.add(key);
      resolved[index] = filled;
    }
  }

  return resolved;
};

// the outcome of a test vector is the value of its last evaluated condition by default
const outcomeOf = ({ vectors, outcomes }: DecisionMapping, index: number): string =>
  outcomes?.[index] ?? vectors[index].replace(/-+$/, "").slice(-1);

/**
 * whether two test vectors of a decision are an independence pair of a condition: the
 * condition is falsy in the first one and truthy in the second one, the outcome differs,
 * and every other condition evaluated in both vectors has the same value. A condition that
 * short-circuiting skipped in either vector (`-`) may have any value.
 * @param decision the decision
 * @param falsy index of the test vector where the condition is falsy
 * @param truthy index of the test vector where the condition is truthy
 * @param condition index of the condition
 */
export function isIndependencePair(
  decision: DecisionMapping,
  falsy: number,
  truthy: number,
  condition: number,
): boolean {
  const f = decision.vectors[falsy];
  const t = decision.vectors[truthy];

  return (
    f[condition] === "F" &&
    t[condition] === "T" &&
    outcomeOf(decision, falsy) !== outcomeOf(decision, truthy) &&
    [...f].every((value, i) => i === condition || value === "-" || t[i] === "-" || value === t[i])
  );
}

// an independence pair of hit test vectors for each condition of the decision, or `null`
export function findIndependencePairs(
  decision: DecisionMapping,
  hits: number[],
): (IndependencePair | null)[] {
  const hit = decision.vectors.map((_, i) => i).filter((i) => hits[i] > 0);

  return decision.conditions.map((_, condition) => {
    for (const falsy of hit) {
      for (const truthy of hit) {
        if (isIndependencePair(decision, falsy, truthy, condition)) return [falsy, truthy];
      }
    }
    return null;
  });
}

/** see `FileCoverage#getIndependencePairs` */
export function independencePairs(
  decisions: Record<string, DecisionMapping>,
  hits: Record<string, number[]>,
): Record<string, (IndependencePair | null)[]> {
  const ret: Record<string, (IndependencePair | null)[]> = {};
  Object.entries(decisions).forEach(([k, decision]) => {
    ret[k] = findIndependencePairs(decision, hits[k] ?? []);
  });
  return ret;
}

/** see `FileCoverage#computeMcdcTotals` */
export function mcdcTotals(
  decisions: Record<string, DecisionMapping>,
  pairs: Record<string, (IndependencePair | null)[]>,
): Totals {
  const ret: Totals = { total: 0, covered: 0, skipped: 0, pct: 0 };

  Object.entries(pairs).forEach(([k, conditionPairs]) => {
    const ignored = decisions[k].ignored ?? [];

    conditionPairs.forEach((pair, i) => {
      if (ignored.includes(i)) {
        ret.skipped += 1;
        return;
      }
      ret.total += 1;
      if (pair !== null) ret.covered += 1;
    });
  });
  ret.pct = percent(ret.covered, ret.total);
  return ret;
}
