import type { KnownTerms } from "@/evaluator/known-terms.ts";
import {
  type Lookup,
  lookupCost,
  lookupFor,
} from "@/evaluator/look-up-pattern.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { isQueryVar } from "@/evaluator/scan-entry.ts";
import { simplePredicate } from "@/quad-store.ts";

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** NextRead is the pattern to read next, with the terms to look up, if any. */
export interface NextRead {
  index: number;
  lookup: Lookup | null;
}

/**
 * nextRead picks the cheapest lookup, or if there is none, the pattern that is
 * likely the shortest to read in full.
 */
export function nextRead(block: PatternStart[], known: KnownTerms): NextRead {
  let best: NextRead = { index: -1, lookup: null };
  let bestCost = Infinity;
  let bestScan = Infinity;
  for (let index = 0; index < block.length; index++) {
    const start = block[index];
    if (start.entry !== null) {
      continue;
    }
    const lookup = lookupFor(start, known);
    if (lookup !== null && lookupCost(lookup) < bestCost) {
      best = { index, lookup };
      bestCost = lookupCost(lookup);
    } else if (bestCost === Infinity && scanCost(start) < bestScan) {
      best = { index, lookup: null };
      bestScan = scanCost(start);
    }
  }
  return best;
}

/**
 * scanCost ranks patterns to read in full: by size if it is known, and otherwise
 * by how much their constants narrow them. An object narrows more than a
 * predicate, but a class often has a large part of all subjects.
 */
function scanCost({ size, pattern }: PatternStart): number {
  if (size !== null) {
    return size;
  }
  const predicate = simplePredicate(pattern.predicate);
  return (
    (isQueryVar(pattern.subject) ? 8 : 0) +
    (isQueryVar(pattern.object) ? 4 : 0) +
    (predicate.value === RDF_TYPE ? 2 : 0) +
    (isQueryVar(predicate) ? 1 : 0)
  );
}
