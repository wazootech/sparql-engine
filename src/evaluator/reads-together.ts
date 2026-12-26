import type { KnownTerms } from "@/evaluator/known-terms.ts";
import type { Lookup } from "@/evaluator/match-terms.ts";
import { variablesOf } from "@/evaluator/narrow-block.ts";
import { lookupsFor, type NextRead } from "@/evaluator/next-read.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import type { RunningReads } from "@/evaluator/running-reads.ts";
import { getQueryVarName } from "@/evaluator/scan-entry.ts";
import { simplePredicate } from "@/quad-store.ts";

/**
 * MAX_LOOKUP_TERMS is the most terms that a join asks a store with matchAny()
 * for. Each costs at least an index search there, so with more of them reading
 * the whole pattern can be cheaper.
 */
export const MAX_LOOKUP_TERMS = 5000;

/**
 * PATIENCE is how many pages a scan waits for lookups. Longer chains of lookups are
 * rare, and each page more would cost another round trip.
 */
const PATIENCE = 2;

/**
 * readsTogether picks the reads to start now from a store that answers after a
 * while, such as a database. A read waits only for a lookup that can make it much
 * shorter:
 *
 * - A pattern with known subjects never waits, as each has few quads.
 * - A lookup by object waits for one that shares a variable, because an object can
 *   have very many quads, and that lookup may show better terms.
 * - A scan waits while any lookup can lead to terms for it. Scans read a page at a
 *   time, so none goes far beyond the first that ends.
 * - After PATIENCE pages, all patterns that wait read on, whatever is running. So
 *   lookups can't hold up a scan for longer than that.
 */
export function readsTogether(
  block: PatternStart[],
  known: KnownTerms,
  running: RunningReads,
): NextRead[] {
  const unread = block.flatMap((start, index) =>
    start.entry === null
      ? [candidateFor(start, index, known, running.of(index))]
      : [],
  );
  const lookups = unread.filter(({ lookup, isRunning }) =>
    isRunning ? lookup !== null : lookup?.position === "subject",
  );
  const byObject = unread
    .filter((one) => !one.isRunning && one.lookup?.position === "object")
    .sort((left, right) => left.terms - right.terms);
  for (const candidate of byObject) {
    if (!lookups.some((one) => sharesVariable(one, candidate))) {
      lookups.push(candidate);
    }
  }
  const isImpatient = running.pages >= PATIENCE;
  let others = unread.filter((one) => !lookups.includes(one));
  const scans = others.filter(({ knowsSubject }) => knowsSubject);
  const reached = [...lookups];
  for (let next = 0; next < reached.length && !isImpatient; next++) {
    const near = others.filter((one) => sharesVariable(one, reached[next]));
    reached.push(...near);
    others = others.filter((one) => !near.includes(one));
  }
  scans.push(...others.filter((one) => !scans.includes(one)));
  return [
    ...lookups.map(({ index, lookup }) => ({ index, lookup })),
    ...scans.map(({ index }) => ({ index, lookup: null })),
  ].filter(({ index }) => running.of(index) === null);
}

/** Candidate is a pattern that is being read, or can be read next. */
interface Candidate extends NextRead {
  readonly isRunning: boolean;
  readonly variables: string[];
  readonly knowsSubject: boolean;
  /** terms is how many terms the lookup has. */
  readonly terms: number;
}

/**
 * candidateFor picks the best way to read a pattern. The quads that its scan gave
 * so far show how many of them each lookup would read again. If that is half of
 * them or more, the scan goes on. So a scan never reads much more than twice what
 * the lookup would. A database can take a request for each page of terms, so a
 * lookup also has no more terms than the scan gave quads.
 */
function candidateFor(
  start: PatternStart,
  index: number,
  known: KnownTerms,
  running: NextRead | null,
): Candidate {
  const { pattern, source } = start;
  const variables = variablesOf({
    ...pattern,
    predicate: simplePredicate(pattern.predicate),
  });
  if (running !== null) {
    const { lookup } = running;
    const terms = lookup === null ? 0 : lookup.terms.length;
    const knowsSubject = false;
    return { index, lookup, isRunning: true, variables, knowsSubject, terms };
  }
  const lookups = lookupsFor(start, known);
  let best: Lookup | null = null;
  let fewest = source.read / 2;
  for (const lookup of source.lookups.declines ? [] : lookups) {
    const { position, terms } = lookup;
    if (terms.length > Math.min(source.read, MAX_LOOKUP_TERMS)) continue;
    const variable = position === "subject" ? pattern.subject : pattern.object;
    const keys = known.keysOf(getQueryVarName(variable))!;
    const hits = source.hitsOf(position, keys);
    if (hits < fewest) {
      best = lookup;
      fewest = hits;
    }
  }
  return {
    index,
    lookup: best,
    isRunning: false,
    variables,
    knowsSubject: lookups.some(({ position }) => position === "subject"),
    terms: best === null ? 0 : best.terms.length,
  };
}

function sharesVariable(one: Candidate, other: Candidate): boolean {
  return one.variables.some((name) => other.variables.includes(name));
}
