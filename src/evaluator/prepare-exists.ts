import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { collectExistsScans } from "@/evaluator/collect-exists-scans.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import { patternListContainsExists } from "@/evaluator/pattern-list-contains-exists.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Pattern } from "@/parser/sparql-parser.ts";

/**
 * prepareExists reads for every EXISTS in the patterns, or returns null when
 * nothing here needs a snapshot. `graph` is the active graph, or null for any.
 */
export async function prepareExists(
  { evaluator }: BgpState,
  patterns: Pattern[],
  graph: RdfTerm | null,
  limits?: ExecutionLimits,
): Promise<ExistsSnapshot | null> {
  if (!patternListContainsExists(patterns)) {
    return null;
  }
  const collectScans = () => collectExistsScans(patterns, graph);
  // Only the projection or modifiers of a subquery need it. Reading for them
  // now shares scans, but one full read is shared anyway, so that one waits
  // until the subquery has its rows: the request may stop before.
  const onlyLater = !patternListContainsExists(patterns, true);
  if (onlyLater && !(await evaluator.readsNarrowly(collectScans, limits))) {
    return null;
  }
  return evaluator.prepareExistsIndex(collectScans, limits);
}
