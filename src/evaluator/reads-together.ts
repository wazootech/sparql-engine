import type { KnownTerms } from "@/evaluator/known-terms.ts";
import {
  type Lookup,
  lookupsFor,
  type NextRead,
} from "@/evaluator/next-read.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import { simplePredicate } from "@/quad-store.ts";

/**
 * MAX_LOOKUP_TERMS is the most terms that a join asks a store with matchAny()
 * for. Each costs at least an index search there, so with more of them reading
 * the whole pattern can be cheaper.
 */
export const MAX_LOOKUP_TERMS = 5000;

/**
 * readsTogether picks the reads to start at the same time from a store that
 * answers after a while, such as a database. A read waits only for a lookup that
 * can make it much shorter:
 *
 * - A pattern with known subjects never waits, as each has few quads.
 * - A lookup by object waits for one that shares a variable, because an object can
 *   have very many quads, and that lookup may show better terms.
 * - A scan waits while any lookup can lead to terms for it. Scans read on together,
 *   twice as far each time, so none goes far beyond the first that ends.
 */
export function readsTogether(
  block: PatternStart[],
  known: KnownTerms,
): NextRead[] {
  const waiting = block.flatMap((start, index) =>
    start.entry === null ? [candidateFor(start, index, known)] : [],
  );
  const lookups = waiting.filter(
    ({ lookup }) => lookup !== null && lookup.position === "subject",
  );
  const byObject = waiting
    .filter(({ lookup }) => lookup !== null && lookup.position === "object")
    .sort((left, right) => left.terms - right.terms);
  for (const candidate of byObject) {
    if (!lookups.some((one) => sharesVariable(one, candidate))) {
      lookups.push(candidate);
    }
  }
  let scans = waiting.filter(({ lookup }) => lookup === null);
  const bySubject = scans.filter(({ knowsSubject }) => knowsSubject);
  const reached = [...lookups];
  for (let next = 0; next < reached.length; next++) {
    const near = scans.filter((one) => sharesVariable(one, reached[next]));
    reached.push(...near);
    scans = scans.filter((one) => !near.includes(one));
  }
  const others = scans.filter(({ knowsSubject }) => !knowsSubject);
  return [...lookups, ...bySubject, ...others].map(({ index, lookup }) => ({
    index,
    lookup,
  }));
}

/** Candidate is a pattern that can be read next. */
interface Candidate extends NextRead {
  readonly variables: string[];
  readonly knowsSubject: boolean;
  /** terms is how many terms the lookup has. */
  readonly terms: number;
}

/**
 * candidateFor picks the best way to read a pattern. The quads that its scan gave
 * so far show how many of them each lookup would read again. If that is half of
 * them or more, the scan goes on. So a scan never reads much more than four times
 * what the lookup would.
 */
function candidateFor(
  start: PatternStart,
  index: number,
  known: KnownTerms,
): Candidate {
  const { pattern, source } = start;
  const variables = [
    pattern.subject,
    simplePredicate(pattern.predicate),
    pattern.object,
  ]
    .filter(isQueryVar)
    .map(getQueryVarName);
  const lookups = lookupsFor(start, known);
  let best: Lookup | null = null;
  let fewest = source.read.length / 2;
  for (const lookup of source.declines ? [] : lookups) {
    const { position } = lookup;
    if (lookup.terms.length > MAX_LOOKUP_TERMS) continue;
    const variable = position === "subject" ? pattern.subject : pattern.object;
    const hits = known.countKnown(
      getQueryVarName(variable),
      source.read.map((quad) =>
        position === "subject" ? quad.subject : quad.object,
      ),
    );
    if (hits < fewest) {
      best = lookup;
      fewest = hits;
    }
  }
  return {
    index,
    lookup: best,
    variables,
    knowsSubject: lookups.some(({ position }) => position === "subject"),
    terms: best === null ? 0 : best.terms.length,
  };
}

function sharesVariable(one: Candidate, other: Candidate): boolean {
  return one.variables.some((name) => other.variables.includes(name));
}
