import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { KnownTerms } from "@/evaluator/known-terms.ts";
import {
  type Lookup,
  lookupCost,
  lookupFor,
  lookUpPattern,
} from "@/evaluator/look-up-pattern.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import {
  getQueryVarName,
  isQueryVar,
  scanEntry,
} from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { simplePredicate } from "@/quad-store.ts";

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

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
 * readWithLookups reads the long patterns of a block. It gives an entry for every
 * pattern, with all quads that can be part of a solution, or null if there is no
 * solution.
 *
 * The patterns read so far leave each variable some terms. For a long pattern it
 * looks up only the quads with those terms, the fewest terms first, and it reads a
 * pattern in full only when there are none or too many. It joins nothing, so the
 * caller can choose the best order for the whole block.
 *
 * Prior art: reducing the inputs of a join with each other's values is the semijoin
 * program of Bernstein and Chiu. Fetching them for a batch of values is the bind
 * join of Haas et al., in batches as in FedX.
 * @see {@link https://doi.org/10.1145/322234.322238 Bernstein and Chiu, "Using Semi-Joins to Solve Relational Queries," Journal of the ACM 28(1), 1981, pp. 25–40}
 * @see {@link https://www.vldb.org/conf/1997/P276.PDF Haas et al., "Optimizing Queries across Diverse Data Sources," VLDB '97, pp. 276–285}
 * @see {@link https://doi.org/10.1007/978-3-642-25073-6_38 Schwarte et al., "FedX: Optimization Techniques for Federated Query Processing on Linked Data," ISWC 2011, pp. 601–616}
 */
export async function readWithLookups(
  store: RdfSource<RdfQuad>,
  starts: PatternStart[],
  bindings: TermBinding[],
  limits?: ExecutionLimits,
): Promise<ScanEntry[] | null> {
  let block = [...starts];
  const known = new KnownTerms(bindings, limits);
  let isNew = block.map(({ entry }) => entry !== null);
  while (block.some(({ entry }) => entry === null)) {
    limits?.check();
    narrowBlock(block, isNew, known);
    if (
      bindings.length === 0 ||
      block.some(({ entry }) => entry !== null && entry.candidates.length === 0)
    ) {
      return null;
    }
    const { index, lookup } = nextRead(block, known);
    const start = block[index];
    let entry: ScanEntry | null = null;
    if (lookup !== null) {
      entry = await lookUpPattern(store, start, lookup, limits);
    }
    if (entry !== null) {
      isNew = block.map((_, at) => at === index);
      block[index] = withEntry(start, entry);
    } else {
      // Patterns that read the same share the read.
      const whole = await scanEntry(store, start.pattern, limits);
      isNew = block.map((one) => one.entry === null && one.key === start.key);
      block = block.map((one, at) => (isNew[at] ? withScan(one, whole) : one));
    }
  }
  return block.map(({ entry }) => entry!);
}

function withEntry(start: PatternStart, entry: ScanEntry): PatternStart {
  return { pattern: start.pattern, key: start.key, size: start.size, entry };
}

/** withScan gives a pattern the full scan of another one that reads the same. */
function withScan(start: PatternStart, whole: ScanEntry): PatternStart {
  const { subject, object } = start.pattern;
  const predicate = simplePredicate(start.pattern.predicate);
  return withEntry(start, { ...whole, subject, predicate, object });
}

/**
 * narrowBlock narrows the patterns that are new, and then those that share a
 * variable of which that ruled out a term.
 */
function narrowBlock(
  block: PatternStart[],
  isNew: boolean[],
  known: KnownTerms,
): void {
  const longest = block.reduce(
    (most, { entry, size }) =>
      entry === null ? Math.max(most, size ?? Infinity) : most,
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
        block[index] = withEntry(block[index], narrowed.entry);
        narrowed.ruledOut.forEach((name) => ruledOut.add(name));
      }
    }
    isDue = block.map(
      ({ entry }) =>
        entry !== null && variablesOf(entry).some((name) => ruledOut.has(name)),
    );
  }
}

function variablesOf({ subject, predicate, object }: ScanEntry): string[] {
  return [subject, predicate, object].filter(isQueryVar).map(getQueryVarName);
}

/** NextRead is the pattern to read next, with the terms to look up, if any. */
interface NextRead {
  index: number;
  lookup: Lookup | null;
}

function nextRead(block: PatternStart[], known: KnownTerms): NextRead {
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
