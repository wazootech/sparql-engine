import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Pattern } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluator } from "@/evaluator/expression-evaluator.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { copyBindingsArray } from "@/evaluator/binding-arrays.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { SolutionTerms } from "@/evaluator/solution-terms.ts";
import type { JoinCostEstimator } from "@/planner/join-cost-estimator.ts";
import type { PatternStatistics } from "@/planner/pattern-statistics.ts";
import type { BgpEvaluator } from "@/evaluator/bgp-evaluator.ts";
import { resolveGraphScope } from "@/quad-store.ts";
import { prepareExists } from "@/evaluator/prepare-exists.ts";
import { evaluatePattern } from "@/evaluator/evaluate-pattern.ts";

/** BgpState shares the evaluator and its configured collaborators across a query. */
export interface BgpState {
  readonly evaluator: BgpEvaluator;
  /** dataset holds every graph, even when the evaluator's own store is one. */
  readonly dataset: RdfSource<RdfQuad>;
  readonly estimator: JoinCostEstimator;
  readonly reorderPatterns: boolean;
  /** longPattern is how many quads make a pattern long (see LONG_PATTERN). */
  readonly longPattern: number;
  readonly expressionEvaluator: ExpressionEvaluator;
}

/** GroupScope holds the active graph and snapshot for one group evaluation. */
export interface GroupScope {
  readonly store: RdfSource<RdfQuad>;
  readonly snapshot: ExistsSnapshot | null;
  readonly stats: PatternStatistics;
  readonly baseIri: string | undefined;
  readonly limits: ExecutionLimits | undefined;
  /** outer has the terms of the solutions that the rows are joined with, if any. */
  readonly outer: SolutionTerms | null;
}

/**
 * evaluateGroup threads the current solutions through a pattern list in
 * written order: each pattern transforms the binding set, so BGP joins
 * constrain it, FILTERs narrow it, OPTIONALs extend it, and MINUSes
 * eliminate it. The lazy slice (issue #74) keeps the solution flow as a
 * streaming iterable between patterns — BGP triple joins, FILTER passes,
 * BIND extensions, and OPTIONAL/MINUS/UNION/VALUES/GRAPH joins all emit
 * incrementally — materializing exactly once at the group boundary, so a
 * long pattern chain no longer holds an intermediate binding array per
 * step. Nested group calls (OPTIONAL/MINUS/UNION/GRAPH bodies, subquery
 * WHEREs) resolve their own groups eagerly here, so their results arrive
 * as arrays; only the enclosing group's own solution flow streams.
 *
 * Prior art: pushing solutions through the pattern chain as a streaming
 * iterator — each operator pulls rows from the previous one instead of
 * materializing per-step arrays — is the Volcano iterator/pipeline model
 * of query evaluation.
 * @see {@link https://doi.org/10.1109/69.273032 Graefe, "Volcano — An Extensible and Parallel Query Evaluation System," IEEE TKDE 6(1), 1994, pp. 120–135}
 */
export async function evaluateGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  store: RdfSource<RdfQuad>,
  stats: PatternStatistics,
  baseIri?: string,
  limits?: ExecutionLimits,
  outer: SolutionTerms | null = null,
): Promise<TermBinding[]> {
  limits?.check();
  // Resolve the EXISTS snapshot once for this group and thread it down, so
  // every hook in the group shares one snapshot reference (issue #72). It also
  // holds what nested groups need, so theirs resolve without another read.
  const snapshot = await prepareExists(
    state,
    patterns,
    resolveGraphScope(store),
    limits,
  );
  const scope: GroupScope = { store, snapshot, stats, baseIri, limits, outer };
  const nonFilters: Pattern[] = [];
  const filters: Pattern[] = [];
  for (const p of patterns) {
    if (p.type === "filter") {
      filters.push(p);
    } else {
      nonFilters.push(p);
    }
  }
  let result: TermBinding[] = bindings;
  // Each pattern boundary is a cancellation checkpoint (issue #122): the
  // check is per pattern, so a long chain stops at the next pattern once
  // the request is aborted (the per-triple check inside joinBgp covers
  // the joins within a BGP block).
  for (const pattern of nonFilters) {
    limits?.check();
    result = await evaluatePattern(state, pattern, result, scope);
  }
  for (const filterPattern of filters) {
    limits?.check();
    result = await evaluatePattern(state, filterPattern, result, scope);
  }
  // Materialize exactly once at the group boundary (an array result — the
  // single-pattern BGP fast path — passes through without a copy).
  return copyBindingsArray(result);
}
