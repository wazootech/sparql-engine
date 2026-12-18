import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { npsEnds, npsExclusions } from "@/evaluator/path-nps-items.ts";
import type { SyncPathScan } from "@/evaluator/path-steps-sync.ts";
import { matchQuadsSync } from "@/evaluator/path-sync.ts";
import type { PathElement } from "@/parser/ast.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";

/** negatedSet keeps one result per edge across both directions (SPARQL 1.1 §18.2.2.1). */
export async function negatedSet(
  items: PathElement[],
  limits: ExecutionLimits | undefined,
  forward: boolean,
  edges: (leaving: boolean) => Promise<RdfQuad[]>,
): Promise<RdfTerm[]> {
  const exclusions = npsExclusions(items, limits);
  const results: RdfTerm[] = [];
  if (exclusions.direct.size > 0) {
    npsEnds(
      await edges(forward),
      exclusions.direct,
      forward ? "object" : "subject",
      results,
    );
  }
  if (exclusions.hasInverse) {
    npsEnds(
      await edges(!forward),
      exclusions.inverse,
      forward ? "subject" : "object",
      results,
    );
  }
  limits?.countRows(results.length);
  return results;
}

/** negatedSetSync evaluates a negated set over the EXISTS snapshot. */
export function negatedSetSync(
  items: PathElement[],
  { candidates, limits }: SyncPathScan,
  term: RdfTerm,
  forward: boolean,
): RdfTerm[] {
  const exclusions = npsExclusions(items, limits);
  limits?.countWork(2 * candidates.length);
  const results: RdfTerm[] = [];
  if (exclusions.direct.size > 0) {
    const quads = matchQuadsSync(
      candidates,
      forward ? term : null,
      null,
      forward ? null : term,
    );
    npsEnds(quads, exclusions.direct, forward ? "object" : "subject", results);
  }
  if (exclusions.hasInverse) {
    const quads = matchQuadsSync(
      candidates,
      forward ? null : term,
      null,
      forward ? term : null,
    );
    npsEnds(quads, exclusions.inverse, forward ? "subject" : "object", results);
  }
  limits?.countRows(results.length);
  return results;
}
