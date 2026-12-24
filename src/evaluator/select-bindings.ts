import type { SelectQuery } from "@/parser/sparql-parser.ts";
import type { BgpEvaluator, TermBinding } from "@/evaluator/bgp-evaluator.ts";
import {
  applySelectPipeline,
  pipelineNeedsExistsIndex,
} from "@/evaluator/select-pipeline.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type {
  ExpressionEvaluationContext,
  ExpressionEvaluator,
} from "@/evaluator/expression-evaluator.ts";

interface SelectContext {
  baseIri: string | undefined;
  limits: ExecutionLimits | undefined;
}

/** selectBindings evaluates WHERE and applies the SELECT solution modifiers. */
export async function selectBindings(
  query: SelectQuery,
  evaluator: BgpEvaluator,
  expressionEvaluator: ExpressionEvaluator,
  { baseIri, limits }: SelectContext,
): Promise<TermBinding[]> {
  // Projection / HAVING / ORDER BY expressions share one candidate set,
  // scoped to the active graph, across every solution (once per query) instead
  // of re-filtering the snapshot per expression evaluation. Only queries that
  // actually use EXISTS in the pipeline prepare the index, before WHERE, which
  // then finds in it what its own EXISTS need. A store that is read once in
  // full waits until after WHERE: that shares the read as well, and the request
  // may stop before it.
  const needsIndex = pipelineNeedsExistsIndex(query);
  const collectScans = () => evaluator.queryScans(query);
  const readsFirst =
    needsIndex && (await evaluator.readsNarrowly(collectScans, limits));
  let pipelineSnapshot = readsFirst
    ? await evaluator.prepareExistsIndex(collectScans, limits)
    : null;
  const rawBindings = await evaluator.evaluateBgp(
    query.where || [],
    baseIri,
    limits,
  );
  if (needsIndex && !readsFirst) {
    pipelineSnapshot = await evaluator.prepareExistsIndex(collectScans, limits);
  }
  const effectiveBase = baseIri ?? query.base;
  const existsContext: ExpressionEvaluationContext = pipelineSnapshot
    ? evaluator.pipelineExistsContext(pipelineSnapshot, limits)
    : {};
  // Assigned after construction: scriptc has no layout for a two-arm
  // conditional spread (one arm must be empty).
  existsContext.baseIri = effectiveBase;
  existsContext.limits = limits;
  limits?.check();
  // The post-BGP SELECT pipeline (grouping/aggregates, HAVING, VALUES,
  // ORDER BY, projection, DISTINCT/REDUCED, OFFSET/LIMIT) is shared with
  // the synchronous EXISTS subquery path — one implementation, two call
  // sites.
  return applySelectPipeline(
    rawBindings,
    query,
    expressionEvaluator,
    existsContext,
  );
}
