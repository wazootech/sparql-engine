import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import type { KnownTerms } from "@/evaluator/known-terms.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";

/**
 * MOST_ROUNDS is how often one pattern is narrowed after a read. A ring of patterns
 * could otherwise rule out one term at a time.
 */
const MOST_ROUNDS = 2;

/**
 * NARROWING_COST is how many quads reading in memory costs as little as narrowing
 * one. A pattern that is not that much shorter than those left to read can't save
 * more than it costs.
 */
const NARROWING_COST = 5;

/**
 * narrowBlock narrows the patterns that are new, and then those that share a
 * variable of which that ruled out a term.
 */
export function narrowBlock(
  block: PatternStart[],
  isNew: boolean[],
  known: KnownTerms,
): void {
  const longest = block.reduce(
    (most, { entry, source }) =>
      entry === null ? Math.max(most, source.size ?? Infinity) : most,
    0,
  );
  let isDue = isNew;
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const ruledOut = new Set<string>();
    for (let index = 0; index < block.length; index++) {
      const { entry } = block[index];
      if (
        entry !== null &&
        (isDue[index] ||
          variablesOf(entry).some((name) => ruledOut.has(name))) &&
        entry.candidates.length * NARROWING_COST <= longest
      ) {
        const narrowed = known.narrow(entry);
        const { pattern, source } = block[index];
        block[index] = { pattern, source, entry: narrowed.entry };
        narrowed.ruledOut.forEach((name) => ruledOut.add(name));
      }
    }
    isDue = block.map(
      ({ entry }) =>
        entry !== null && variablesOf(entry).some((name) => ruledOut.has(name)),
    );
  }
}

/** variablesOf lists the names of the variables of a pattern. */
export function variablesOf({
  subject,
  predicate,
  object,
}: Pick<ScanEntry, "subject" | "predicate" | "object">): string[] {
  return [subject, predicate, object].filter(isQueryVar).map(getQueryVarName);
}
