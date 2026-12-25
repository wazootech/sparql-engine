import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";
import { defaultGraphInstance } from "@/term/data-factory.ts";
import {
  type ExpressionEvaluationContext,
  ExpressionEvaluator,
  type ExpressionEvaluatorOptions,
} from "@/evaluator/expression-evaluator.ts";
import {
  datasetStoreOf,
  GraphScopedStore,
  resolveGraphScope,
  storeVersion,
} from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { existsScope, type ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import type { ExistsScan } from "@/evaluator/exists-scan.ts";
import { ExistsReads } from "@/evaluator/exists-reads.ts";
import { collectExistsScans } from "@/evaluator/collect-exists-scans.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { LONG_PATTERN } from "@/evaluator/pattern-start.ts";
import {
  BaselineJoinCostEstimator,
  type JoinCostEstimator,
} from "@/planner/join-cost-estimator.ts";
import { PatternStatistics } from "@/planner/pattern-statistics.ts";
import { storeKindOf } from "@/store-kind.ts";
import { type BgpState, evaluateGroup } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsScoped } from "@/evaluator/evaluate-exists-group.ts";

export type { TermBinding } from "@/evaluator/join.ts";

/**
 * BgpEvaluatorOptions configures BgpEvaluator.
 */
export interface BgpEvaluatorOptions extends ExpressionEvaluatorOptions {
  /**
   * reorderPatterns dynamically reorders BGP triple patterns by estimated
   * join cost before joining: each pattern is scanned once up front (the
   * hash join scans each pattern exactly once regardless of order), and the
   * pattern minimizing the estimated quad iterations against the current
   * bindings is joined next. The estimate combines the pattern's true store
   * cardinality with bound-variable selectivity, so a pattern whose variable
   * is already bound by earlier joins is processed early even when it has
   * many candidates. Defaults to true. Disabling it preserves written order
   * exactly.
   *
   * Prior art: greedy BGP join ordering driven by per-pattern selectivity
   * estimates — each pattern scanned once, then joined in ascending
   * estimated cost — is the approach of Stocker et al., rooted in System
   * R's cost-based join ordering and access-path selection.
   * @see {@link https://doi.org/10.1145/1367497.1367578 Stocker et al., "SPARQL Basic Graph Pattern Optimization Using Selectivity Estimation," WWW '08, ACM, 2008, pp. 595–604}
   * @see {@link https://doi.org/10.1145/582095.582099 Selinger et al., "Access Path Selection in a Relational Database Management System," SIGMOD '79, pp. 23–34}
   */
  reorderPatterns?: boolean;

  /**
   * estimator supplies the join-cost estimator the reorderer uses to pick
   * the next pattern to join (see JoinCostEstimator for the contract).
   * Defaults to BaselineJoinCostEstimator, whose costs match the DP
   * join-order search (issue #130): small BGPs get the globally optimal
   * order, larger ones the greedy stepwise choice. An injected custom
   * estimator keeps the greedy loop, which consults it per step with the
   * real bindings. The estimate affects only join order — never results
   * (SPARQL 1.1 §18.2.2).
   */
  estimator?: JoinCostEstimator;

  /** longPattern replaces LONG_PATTERN, so that tests can use little data. */
  longPattern?: number;
}

/**
 * BgpEvaluator evaluates SPARQL group graph patterns against an RDF/JS Store.
 * It is the pattern-sequence orchestrator: it walks a group's patterns left
 * to right threading solutions, delegating BGP joins to the join module and
 * combining pattern forms — OPTIONAL becomes a left join, MINUS a
 * shared-variable anti-join, UNION an evaluated-or branches case, FILTER
 * an expression pass, VALUES a natural join with a data block, BIND an
 * extend pass, GRAPH a graph-scoped evaluation over a scoped store view,
 * and nested groups recurse. SERVICE raises a clear error (SILENT yields
 * the input solutions) rather than running against the local store.
 *
 * Prior art: the algebra translations — OPTIONAL as LeftJoin(P1, P2, F),
 * MINUS as a shared-variable anti-join, BIND as Extend, VALUES as a
 * natural join, UNION as Join(P, Union(Q1, Q2)) — follow the formal SPARQL
 * algebra of Pérez, Arenas & Gutierrez, as adopted by the SPARQL 1.1 spec
 * §18.2.
 * @see {@link https://doi.org/10.1145/1567274.1567278 Pérez, Arenas & Gutierrez, "Semantics and Complexity of SPARQL," ACM TODS 34(3), 2009, art. 16}
 * @see {@link https://www.w3.org/TR/sparql11-query/ Harris & Seaborne (eds.), "SPARQL 1.1 Query Language," W3C Recommendation, 2013}
 */
export class BgpEvaluator {
  private readonly state: BgpState;

  /**
   * existsReads holds what the synchronous EXISTS hooks probe, from any graph
   * of the dataset and not only the active one.
   */
  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly options: BgpEvaluatorOptions = {},
    private readonly existsReads: ExistsReads = new ExistsReads(
      datasetStoreOf(store),
    ),
  ) {
    this.state = {
      dataset: datasetStoreOf(this.store),
      reorderPatterns: options.reorderPatterns ?? true,
      longPattern: options.longPattern ?? LONG_PATTERN,
      estimator: options.estimator ?? new BaselineJoinCostEstimator(),
      expressionEvaluator: new ExpressionEvaluator(options),
      evaluator: this,
    };
  }

  /**
   * evaluateBgp evaluates a WHERE-clause pattern list from the empty
   * binding, producing all solution bindings (as RDF/JS terms). The
   * optional baseIri is the effective query base (the BASE directive, or
   * the request-level base when the query has no directive) threaded into
   * every expression context so IRI()/relative IRIs resolve uniformly.
   */
  public async evaluateBgp(
    patterns: Pattern[],
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    // See docs/05-testing.md for the Comunica version.
    // The top-level evaluation runs against the default graph (matching
    // Comunica, whose plain patterns never see named-graph quads); GRAPH
    // patterns scope further inside. One statistics source is created per
    // query evaluation and threaded through every group, so pattern
    // statistics are computed once per query (issue #129) — the greedy
    // reorder loop and repeated BGP blocks never re-derive them.
    const defaultScope =
      storeKindOf(this.store) === "graph-scoped"
        ? (this.store as GraphScopedStore)
        : new GraphScopedStore(this.store, defaultGraphInstance);
    const stats = new PatternStatistics(this.store);
    return await evaluateGroup(
      this.state,
      patterns,
      [{}],
      defaultScope,
      stats,
      baseIri,
      limits,
    );
  }

  /**
   * prepareExistsIndex resolves the synchronous QuadIndex snapshot used by
   * the EXISTS hooks, reading from the store only what the given scans need
   * and no earlier call already read (see ExistsReads). It returns the snapshot
   * so callers hold their own reference instead of re-reading the shared cache
   * mid-evaluation.
   *
   * Prior art: evaluating a correlated EXISTS as a semi-join — probe the
   * (once-drained, once-indexed) candidate set per outer solution instead
   * of re-evaluating the subquery — is the semi-join reduction of
   * Bernstein & Chiu; keeping the snapshot across queries with a
   * mutation-version check is a materialized-view cache with lazy
   * invalidation.
   * @see {@link https://doi.org/10.1145/322234.322238 Bernstein & Chiu, "Using Semi-Joins to Solve Relational Queries," JACM 28(1), 1981, pp. 25–40}
   * @see {@link https://dblp.org/rec/journals/debu/GuptaM95.html Gupta & Mumick, "Maintenance of Materialized Views: Problems, Techniques and Applications," IEEE Data Eng. Bulletin 18(2), 1995, pp. 3–18}
   */
  public prepareExistsIndex(
    collectScans: () => ExistsScan[],
    limits?: ExecutionLimits,
  ): Promise<ExistsSnapshot> {
    return this.existsReads.snapshot(collectScans, limits);
  }

  /** keptExistsSnapshot returns what EXISTS last read, if it is still current. */
  public keptExistsSnapshot(): ExistsSnapshot | null {
    return this.existsReads.kept();
  }

  /**
   * readsNarrowly tells whether the store takes a narrow scan for each pattern,
   * or is read once in full (see ReadsNarrowlyHook).
   */
  public readsNarrowly(
    collectScans: () => ExistsScan[],
    limits?: ExecutionLimits,
  ): Promise<boolean> {
    return this.existsReads.readsNarrowly(collectScans, limits);
  }

  /**
   * queryScans lists what EXISTS needs in a whole query, WHERE clause and the
   * projection, GROUP BY, HAVING and ORDER BY expressions together, so that
   * they share one plan of what to read.
   */
  public queryScans(query: SelectQuery): ExistsScan[] {
    return collectExistsScans([query], resolveGraphScope(this.store));
  }

  /**
   * pipelineExistsContext builds a scoped expression context over the
   * active graph's candidates for the SELECT pipeline (projection / HAVING
   * / ORDER BY expressions). The caller must have prepared the EXISTS index
   * (the pipelineNeedsExistsIndex gate), and every solution then shares one
   * candidate filter per query instead of re-filtering the snapshot per
   * expression evaluation.
   */
  public pipelineExistsContext(
    snapshot: ExistsSnapshot,
    limits?: ExecutionLimits,
  ): ExpressionEvaluationContext {
    const scope = existsScope(
      snapshot,
      resolveGraphScope(this.store),
      undefined,
      limits,
    );
    return {
      evaluateExists: (pattern, solution) =>
        evaluateExistsScoped(this.state, pattern, solution, scope),
    };
  }

  /**
   * forStore returns a fresh BgpEvaluator over the given store view with the
   * same options: a query's FROM / FROM NAMED dataset, or the active graph of
   * a subquery or a WITH update. A view of the same dataset shares the EXISTS
   * reads, so a subquery run once per graph reads the store once.
   */
  public forStore(store: RdfSource<RdfQuad>): BgpEvaluator {
    const sameDataset = datasetStoreOf(store) === this.state.dataset;
    return new BgpEvaluator(
      store,
      this.options,
      sameDataset ? this.existsReads : undefined,
    );
  }

  /**
   * forRequest returns the evaluator for one query or update operation. A store
   * without a version may change between requests without a sign of it, so each
   * request starts with no EXISTS reads.
   */
  public forRequest(): BgpEvaluator {
    return storeVersion(this.store) === null
      ? new BgpEvaluator(this.store, this.options)
      : this;
  }
}
