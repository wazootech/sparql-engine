import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-store.ts";

/** MatchPattern holds the terms of one match(), with null for any term. */
export interface MatchPattern {
  readonly subject: RdfTerm | null;
  readonly predicate: RdfTerm | null;
  readonly object: RdfTerm | null;
  readonly graph: RdfTerm | null;
}

/**
 * MAX_CONCURRENT_READS is how many reads of one call run at the same time. A
 * Worker can have six connections open, to D1 or anything else, and a query can
 * have hundreds of reads, so this leaves some for the rest of the request.
 */
const MAX_CONCURRENT_READS = 4;

/**
 * matchEach reads the quads of each pattern, in the order of the patterns, and
 * starts no more reads once one has failed.
 */
export async function matchEach(
  store: RdfSource<RdfQuad>,
  patterns: MatchPattern[],
  limits?: ExecutionLimits,
): Promise<RdfQuad[][]> {
  const results: RdfQuad[][] = patterns.map((): RdfQuad[] => []);
  let next = 0;
  const readInTurn = async (): Promise<void> => {
    while (next < patterns.length) {
      const index = next++;
      const { subject, predicate, object, graph } = patterns[index];
      try {
        results[index] = await matchQuads(
          store,
          subject,
          predicate,
          object,
          graph,
          limits,
        );
      } catch (error) {
        next = patterns.length;
        throw error;
      }
    }
  };
  const lanes = Math.min(MAX_CONCURRENT_READS, patterns.length);
  await Promise.all(Array.from({ length: lanes }, readInTurn));
  return results;
}
