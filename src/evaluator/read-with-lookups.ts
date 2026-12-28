import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { KnownTerms } from "@/evaluator/known-terms.ts";
import { narrowBlock } from "@/evaluator/narrow-block.ts";
import { type NextRead, nextMemoryRead } from "@/evaluator/next-read.ts";
import {
  entryOf,
  openPatterns,
  type PatternStart,
  startPatterns,
} from "@/evaluator/pattern-start.ts";
import { readsTogether } from "@/evaluator/reads-together.ts";
import { type FinishedRead, RunningReads } from "@/evaluator/running-reads.ts";
import { SolutionTerms } from "@/evaluator/solution-terms.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";

/**
 * readWithLookups reads the patterns of a block, and of the long ones only the
 * quads that can be part of a solution, if that takes fewer reads. It gives an
 * entry for every pattern. If there is no solution, those it did not need to read
 * are empty.
 *
 * The patterns read so far leave each variable some terms. For a long pattern it
 * looks up only the quads with those terms, and it reads a pattern in full only
 * when there are none or too many. It joins nothing, so the caller can choose the
 * best order for the whole block. `outer` has the terms of the solutions that the
 * block is joined with later.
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
  outer: SolutionTerms | null = null,
): Promise<ScanEntry[]> {
  let block = openPatterns(store, patterns, long, limits);
  try {
    block = await startPatterns(store, block, long, limits);
    const known = new KnownTerms(
      new SolutionTerms(bindings, outer, limits),
      limits,
    );
    const running = new RunningReads();
    let isNew = block.map(({ entry }) => entry !== null);
    while (block.some(({ entry }) => entry === null)) {
      narrowBlock(block, isNew, known);
      if (bindings.length === 0 || block.some(isEmpty)) {
        break;
      }
      for (const next of nextReads(block, known, running)) {
        const { source } = block[next.index];
        running.start(next, (onPage) => readOne(source, next, onPage));
      }
      const before = block;
      block = withFinished(before, await running.next());
      isNew = block.map((start, index) => start !== before[index]);
    }
  } finally {
    for (const { source } of block) source.close();
  }
  return block.map(
    ({ pattern, entry }) =>
      entry ?? { ...entryOf(pattern, { candidates: [] }), unread: true },
  );
}

/** nextReads picks the reads that can start now. */
function nextReads(
  block: PatternStart[],
  known: KnownTerms,
  running: RunningReads,
): NextRead[] {
  return block[0].source.size === null
    ? readsTogether(block, known, running)
    : [nextMemoryRead(block, known)];
}

/** readOne looks up terms, or lets the scan of the pattern go on by a page. */
async function readOne(
  source: PatternStart["source"],
  { lookup }: NextRead,
  onPage: () => void,
): Promise<RdfQuad[] | null> {
  if (lookup !== null) {
    return await source.lookups.lookUp(lookup, onPage);
  }
  await source.readPage();
  return source.whole;
}

/** withFinished gives the patterns of a block the quads that were read for them. */
function withFinished(
  block: PatternStart[],
  finished: FinishedRead[],
): PatternStart[] {
  return block.map((start, index): PatternStart => {
    const { pattern, source, entry } = start;
    const read = finished.find((one) => one.index === index);
    const candidates = read?.candidates ?? source.whole;
    return entry !== null || candidates === null
      ? start
      : { pattern, source, entry: entryOf(pattern, { candidates }) };
  });
}

function isEmpty({ entry }: PatternStart): boolean {
  return entry !== null && entry.candidates.length === 0;
}
