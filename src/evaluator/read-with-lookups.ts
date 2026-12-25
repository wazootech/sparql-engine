import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { joinTriplePattern } from "@/evaluator/join-triple-pattern.ts";
import { lookUpPattern } from "@/evaluator/look-up-pattern.ts";
import { nextPattern, variablesOf } from "@/evaluator/next-pattern.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { scanEntry } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { boundVariables } from "@/planner/join-order-search.ts";
import { simplePredicate } from "@/quad-store.ts";

/**
 * readWithLookups reads the long patterns of a block. It gives an entry for every
 * pattern, with all quads that can be part of a solution, or null if there is no
 * solution.
 *
 * To know which quads those are, it joins the short patterns that share a variable,
 * and looks up only the quads of a long pattern that these solutions can join. It
 * reads a long pattern in full only when nothing narrows it, or when the next join
 * would multiply the solutions. The solutions are dropped at the end, so that the
 * caller can choose the best order for the whole block.
 *
 * Prior art: fetching the matches of one side for a batch of bindings of the
 * other is the bind join of Haas et al., in batches as in FedX. Reducing the
 * inputs before joining them is the semijoin program of Bernstein and Chiu.
 * @see {@link https://www.vldb.org/conf/1997/P276.PDF Haas et al., "Optimizing Queries across Diverse Data Sources," VLDB '97, pp. 276–285}
 * @see {@link https://doi.org/10.1007/978-3-642-25073-6_38 Schwarte et al., "FedX: Optimization Techniques for Federated Query Processing on Linked Data," ISWC 2011, pp. 601–616}
 * @see {@link https://doi.org/10.1145/322234.322238 Bernstein and Chiu, "Using Semi-Joins to Solve Relational Queries," Journal of the ACM 28(1), 1981, pp. 25–40}
 */
export async function readWithLookups(
  store: RdfSource<RdfQuad>,
  starts: PatternStart[],
  bindings: TermBinding[],
  long: number,
  limits?: ExecutionLimits,
): Promise<ScanEntry[] | null> {
  let remaining = [...starts];
  const joined: ScanEntry[] = [];
  const bound = boundVariables(bindings);
  let result = bindings;
  while (remaining.some(({ entry }) => entry === null)) {
    if (result.length === 0) {
      return null;
    }
    limits?.check();
    const { start, lookup } = nextPattern(
      remaining,
      bound,
      result,
      long,
      limits,
    );
    if (start.entry !== null) {
      remaining.splice(remaining.indexOf(start), 1);
      joined.push(start.entry);
      result = joinTriplePattern(result, start.entry, null, null, limits);
      variablesOf(start).forEach((name) => bound.add(name));
      continue;
    }
    let entry: ScanEntry | null = null;
    if (lookup !== null) {
      entry = await lookUpPattern(store, start, lookup, limits);
    }
    if (entry === null) {
      const whole = await scanEntry(store, start.pattern, limits);
      remaining = remaining.map((other) => withScan(other, start, whole));
    } else {
      remaining[remaining.indexOf(start)] = { ...start, entry };
    }
  }
  return [...joined, ...remaining.map(({ entry }) => entry!)];
}

/** withScan gives a pattern the full scan of another one that reads the same. */
function withScan(
  start: PatternStart,
  scanned: PatternStart,
  whole: ScanEntry,
): PatternStart {
  if (start.entry !== null || start.key !== scanned.key) {
    return start;
  }
  const { subject, object } = start.pattern;
  const predicate = simplePredicate(start.pattern.predicate);
  return { ...start, entry: { ...whole, subject, predicate, object } };
}
