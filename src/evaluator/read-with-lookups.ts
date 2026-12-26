import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { KnownTerms } from "@/evaluator/known-terms.ts";
import { type Lookup, nextMemoryRead } from "@/evaluator/next-read.ts";
import {
  entryOf,
  openPatterns,
  type PatternStart,
  startPatterns,
} from "@/evaluator/pattern-start.ts";
import { readsTogether } from "@/evaluator/reads-together.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";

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
 * readWithLookups reads the patterns of a block, and of the long ones only the
 * quads that can be part of a solution, if that takes fewer reads. It gives an
 * entry for every pattern. If there is no solution, those it did not need to read
 * are empty.
 *
 * The patterns read so far leave each variable some terms. For a long pattern it
 * looks up only the quads with those terms, and it reads a pattern in full only
 * when there are none or too many. It joins nothing, so the caller can choose the
 * best order for the whole block.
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
  patterns: Triple[],
  bindings: TermBinding[],
  long: number,
  limits?: ExecutionLimits,
): Promise<ScanEntry[]> {
  let block = openPatterns(store, patterns, limits);
  try {
    block = await startPatterns(store, block, long, limits);
    const known = new KnownTerms(bindings, limits);
    let isNew = block.map(({ entry }) => entry !== null);
    while (block.some(({ entry }) => entry === null)) {
      narrowBlock(block, isNew, known);
      if (bindings.length === 0 || block.some(isEmpty)) {
        break;
      }
      const reads =
        block[0].source.size === null
          ? readsTogether(block, known)
          : [nextMemoryRead(block, known)];
      const before = block;
      const found = await Promise.all(
        reads.map(({ index, lookup }) => readOne(before[index], lookup)),
      );
      block = before.map(({ pattern, source, entry }, index) => {
        const at = reads.findIndex((read) => read.index === index);
        const candidates = found[at] ?? source.whole;
        return entry !== null || candidates === null
          ? before[index]
          : { pattern, source, entry: entryOf(pattern, { candidates }) };
      });
      isNew = block.map((start, index) => start !== before[index]);
    }
  } finally {
    for (const { source } of block) source.close();
  }
  return block.map(
    ({ pattern, entry }) => entry ?? entryOf(pattern, { candidates: [] }),
  );
}

/** readOne looks up terms, or reads twice as much of the pattern as before. */
async function readOne(
  { source }: PatternStart,
  lookup: Lookup | null,
): Promise<RdfQuad[] | null> {
  if (lookup !== null) {
    return await source.lookUp(lookup.position, lookup.terms);
  }
  await source.readTo(2 * source.read.length);
  return source.whole;
}

function isEmpty({ entry }: PatternStart): boolean {
  return entry !== null && entry.candidates.length === 0;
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

function variablesOf({ subject, predicate, object }: ScanEntry): string[] {
  return [subject, predicate, object].filter(isQueryVar).map(getQueryVarName);
}
