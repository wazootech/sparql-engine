import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  Expression,
  Pattern,
  SelectQuery,
  Triple,
} from "@/parser/sparql-parser.ts";
import { defaultGraphInstance } from "@/term/data-factory.ts";
import {
  type ExpressionEvaluationContext,
  ExpressionEvaluator,
  type ExpressionEvaluatorOptions,
} from "@/evaluator/expression-evaluator.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import {
  buildQuadIndex,
  GraphScopedStore,
  matchQuads,
  namedGraphs,
  type QuadIndex,
  resolveGraphScope,
  simplePredicate,
  storeVersion,
} from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  existsCandidates,
  existsScope,
  type ExistsScope,
  type ExistsSnapshot,
  namedGraphTerms,
} from "@/evaluator/exists-scope.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { scanEntries } from "@/evaluator/scan-entries.ts";
import {
  innerJoin,
  isPropertyPath,
  joinPathPattern,
  joinTriplePattern,
  leftJoin,
  minus,
  scanEntry,
  scanPathEntry,
  scanPathEntrySync,
} from "@/evaluator/join.ts";
import { applySelectPipeline } from "@/evaluator/select-pipeline.ts";
import {
  copyBindingsArray,
  filterBindingsArray,
  mapBindingsArray,
} from "@/evaluator/binding-arrays.ts";
import type {
  BindingFilter,
  ScanEntry,
  TermBinding,
} from "@/evaluator/join.ts";
import { requireQuadGraph } from "@/term/quad-narrow.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import {
  BaselineJoinCostEstimator,
  estimateBaselineJoinCost,
  type JoinCostEstimator,
  patternVariableName,
} from "@/planner/join-cost-estimator.ts";
import { PatternStatistics } from "@/planner/pattern-statistics.ts";
import { storeKindOf } from "@/store-kind.ts";
import {
  boundVariables,
  DP_MAX_PATTERNS,
  searchBestJoinOrder,
} from "@/planner/join-order-search.ts";
import { expandReifiedTriples, isReifiesPattern } from "@/evaluator/reified.ts";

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
}

/**
 * BgpEvaluator evaluates SPARQL group graph patterns against an RDF/JS Store.
 * It is the pattern-sequence orchestrator: it walks a group's patterns left
 * to right threading solutions, delegating BGP joins to the join module and
 * combining pattern forms — OPTIONAL becomes a left join, MINUS a
 * shared-variable anti-join, UNION an evaluated-or branches case, FILTER
 * an expression pass, VALUES a natural join with a data block, BIND an
 * extend pass, GRAPH a graph-scoped evaluation over a scoped store view,
 * and nested groups recurse. Unsupported pattern types (SERVICE) raise a
 * clear error rather than being silently dropped.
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
  private readonly reorderPatterns: boolean;

  /** estimator scores pattern joins for the greedy reorderer (see options). */
  private readonly estimator: JoinCostEstimator;

  /**
   * existsSnapshot is the drained, indexed snapshot of the evaluator's store
   * that the synchronous EXISTS hooks probe. It is cached across queries and
   * rebuilt by prepareExistsIndex when the store's mutation version changes.
   */
  private existsSnapshot: ExistsSnapshot | null = null;

  /** expressionEvaluator evaluates FILTER expressions against solutions. */
  private readonly expressionEvaluator: ExpressionEvaluator;

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly options: BgpEvaluatorOptions = {},
  ) {
    this.reorderPatterns = options.reorderPatterns ?? true;
    this.estimator = options.estimator ?? new BaselineJoinCostEstimator();
    this.expressionEvaluator = new ExpressionEvaluator(options);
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
    return await this.evaluateGroup(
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
   * the EXISTS hooks, draining the store only when the cached snapshot is
   * missing or stale (mutation version changed, or the store exposes no
   * version). It returns the snapshot so callers hold their own reference
   * instead of re-reading the shared cache mid-evaluation; concurrent calls
   * resolving at the same time each drain and keep their own snapshot.
   * The SparqlEvaluator calls it for projection / ORDER BY / HAVING
   * expressions when they contain EXISTS even though the WHERE clause does
   * not. A snapshot of a store without a version is not kept.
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
  public async prepareExistsIndex(
    limits?: ExecutionLimits,
  ): Promise<ExistsSnapshot> {
    const version = storeVersion(this.store);
    const cached = this.existsSnapshot;
    if (cached !== null && version !== null && cached.version === version) {
      return cached;
    }
    const quads = await matchQuads(this.store, null, null, null, null, limits);
    const snapshot = { quads, index: buildQuadIndex(quads), version };
    this.existsSnapshot = version === null ? null : snapshot;
    return snapshot;
  }

  /**
   * existsIndexForScope returns the prepared snapshot index for reuse by the
   * main BGP join path, or null when reuse would be unsafe. The snapshot
   * spans every graph, but the main path scans through a graph-scoped store
   * view, so the two universes coincide only when the current scope is the
   * default graph and the store holds no named-graph quads (then every
   * scanned quad is in the snapshot). In every other case — a named scope,
   * or named graphs in the store — probing the all-graph index could return
   * quads outside the scope, so the per-join build over the scoped candidates
   * stays.
   */
  private existsIndexForScope(
    store: RdfSource<RdfQuad>,
    snapshot: ExistsSnapshot | null,
  ): QuadIndex | null {
    if (snapshot === null) {
      return null;
    }
    if (
      storeKindOf(store) === "graph-scoped" &&
      (store as GraphScopedStore).graphTermType !== "DefaultGraph"
    ) {
      return null;
    }
    if (snapshot.quads.some((item) => item.graph.termType !== "DefaultGraph")) {
      return null;
    }
    return snapshot.index;
  }

  /**
   * evaluateExists implements the injected pattern-evaluation hook: a group
   * pattern evaluated against one incoming solution, returning whether any
   * solution matches. Correlated (the solution's bindings are visible
   * inside), and only the boolean survives — inner bindings are discarded.
   * The graph parameter scopes the evaluation (the default graph at the top
   * level, the enclosing GRAPH's term inside one).
   */
  public evaluateExists(
    pattern: Pattern,
    solution: TermBinding,
    graph?: RdfTerm,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): boolean {
    // Capture the current snapshot once at entry, so a concurrent call's
    // rebuild (issue #72) cannot swap it while this probe is in flight.
    const snapshot = this.existsSnapshot;
    if (snapshot === null) {
      throw new Error(
        "EXISTS requires a prepared pattern index: call prepareExistsIndex() first",
      );
    }
    // The snapshot is filtered to the graph scope exactly once per
    // evaluateExists call; the recursive probes reuse these candidates (see
    // evaluateExistsScoped) instead of re-filtering per nested EXISTS.
    return this.evaluateExistsScoped(
      pattern,
      solution,
      existsScope(snapshot, graph ?? defaultGraphInstance, baseIri, limits),
    );
  }

  /**
   * evaluateExistsScoped runs an EXISTS probe against an already
   * graph-scoped candidate set, skipping the per-call snapshot filter. The
   * recursive hooks (nested EXISTS/NOT EXISTS and subqueries inside EXISTS)
   * call this with the enclosing call's candidates, so nesting costs only
   * the extra probe work — not another O(snapshot) filter per probe.
   */
  private evaluateExistsScoped(
    pattern: Pattern,
    solution: TermBinding,
    scope: ExistsScope,
  ): boolean {
    const patterns = pattern.type === "group" ? pattern.patterns : [pattern];
    return this.evaluateExistsGroup(patterns, [solution], scope).length > 0;
  }

  /**
   * evaluateExistsGroup threads solutions through a pattern list with the
   * synchronous exists evaluator, mirroring evaluateGroup for the pattern
   * forms the W3C EXISTS surface exercises (BGP, FILTER, GRAPH, BIND,
   * VALUES, OPTIONAL, MINUS, UNION, property paths, and nested EXISTS —
   * all over the graph-scoped candidate set, reusing the same join.ts
   * primitives as the main path). Every pattern form the grammar allows
   * inside a group — including subqueries — evaluates here.
   */
  private evaluateExistsGroup(
    patterns: Pattern[],
    bindings: TermBinding[],
    scope: ExistsScope,
  ): TermBinding[] {
    // The synchronous EXISTS path stays eager (the decided sync-hook
    // contract): every pattern form returns a materialized array, including
    // the join generators collected at each pattern's return.
    let result = bindings;
    for (const pattern of patterns) {
      result = this.evaluateExistsPattern(pattern, result, scope);
    }
    return result;
  }

  private evaluateExistsPattern(
    pattern: Pattern,
    bindings: TermBinding[],
    scope: ExistsScope,
  ): TermBinding[] {
    const { candidates, graph, index, quads, baseIri, limits } = scope;
    limits?.countPattern();
    const context: ExpressionEvaluationContext = {
      evaluateExists: (subPattern, solution) =>
        this.evaluateExistsScoped(subPattern, solution, scope),
      baseIri,
      limits,
    };
    // The dispatch arms are exhaustive, so the default arm has no typed
    // pattern left to read a discriminant from; keep it as a plain string.
    const patternType: string = pattern.type;
    switch (pattern.type) {
      case "bgp": {
        let result = bindings;
        for (const triple of expandReifiedTriples(pattern.triples)) {
          if (isPropertyPath(triple.predicate)) {
            // Property paths inside EXISTS evaluate synchronously over the
            // graph-scoped candidate set, mirroring the main-pattern
            // scanPathEntry semantics (pair dedup unless multiset, constant
            // endpoint pruning, reflexive closures over the scope's nodes).
            const entry = scanPathEntrySync(
              candidates,
              triple.predicate,
              triple.subject,
              triple.object,
              limits,
            );
            result = joinPathPattern(result, entry, limits);
            continue;
          }
          const predicate = simplePredicate(triple.predicate);
          const reifies = isReifiesPattern(predicate, triple.object);
          const tripleTermObject =
            !reifies && triple.object.termType === "Quad";
          const entry: ScanEntry = {
            subject: triple.subject,
            predicate,
            object: triple.object,
            reifies,
            tripleTermObject,
            // probeQuadIndex checks only s/p/o, so the graph scope is
            // enforced on the probed matches via the join's graphScope (the
            // prebuilt snapshot index spans every graph). Reifies patterns
            // scan every `rdf:reifies` statement in the scope, and
            // triple-term objects scan every quad with a triple-term object
            // (both subsets of the scoped candidates).
            candidates: existsCandidates(scope, reifies, tripleTermObject),
          };
          // The join probes the once-per-query snapshot index with each
          // solution's resolved positions (constants and bound variables)
          // instead of rebuilding an index over the probed bucket per
          // solution — the EXISTS hook joins one solution at a time. The
          // index is the call's captured snapshot, never re-read from the
          // shared cache mid-evaluation (issue #72). The group materializes
          // the generator at the pattern boundary, so the sync path stays
          // eager.
          result = joinTriplePattern(result, entry, index, graph, limits);
        }
        return result;
      }
      case "filter":
        return filterBindingsArray(
          bindings,
          (binding) =>
            this.expressionEvaluator.filterPasses(
              pattern.expression,
              binding,
              context,
            ),
          limits,
        );
      case "graph": {
        const name = pattern.name;
        // Read the type once as a plain string: both arms below are known
        // term shapes, so the fallthrough throw has no typed value left to
        // read from (and scriptc has no layout for reading through a cast of
        // the empty type).
        const nameTermType: string = name.termType;
        if (name.termType === "NamedNode") {
          return this.evaluateExistsGroup(
            pattern.patterns,
            bindings,
            existsScope(scope, sparqlTermToRdfTerm(name), baseIri, limits),
          );
        }
        if (name.termType === "Variable") {
          // GRAPH ?g with ?g already bound from outside restricts the scope
          // to that graph (Join semantics); otherwise every named graph is
          // enumerated and ?g bound per match.
          const result: TermBinding[] = [];
          for (const binding of bindings) {
            const boundGraph = binding[name.value];
            if (boundGraph !== undefined) {
              const inner = this.evaluateExistsGroup(
                pattern.patterns,
                [binding],
                existsScope(scope, boundGraph, baseIri, limits),
              );
              for (const innerBinding of inner) {
                result.push(innerBinding);
              }
            } else {
              limits?.countWork(quads.length);
              for (const graphTerm of namedGraphTerms(quads)) {
                const inner = this.evaluateExistsGroup(
                  pattern.patterns,
                  [binding],
                  existsScope(scope, graphTerm, baseIri, limits),
                );
                for (const innerBinding of inner) {
                  limits?.countRow(innerBinding);
                  innerBinding[name.value] = graphTerm;
                  result.push(innerBinding);
                }
              }
            }
          }
          return result;
        }
        throw new Error(
          "Unsupported GRAPH name term type inside EXISTS: " + nameTermType,
        );
      }
      case "bind":
        return mapBindingsArray(bindings, (binding) => {
          const value = this.expressionEvaluator.evaluate(
            pattern.expression,
            binding,
            context,
          );
          if (
            value === undefined ||
            binding[pattern.variable.value] !== undefined
          ) {
            limits?.countWork(1);
            return binding;
          }
          const extended = { ...binding, [pattern.variable.value]: value };
          limits?.countRow(extended);
          return extended;
        });
      case "values":
        return joinValues(bindings, pattern.values, limits);
      case "optional": {
        // The OPTIONAL group's own FILTER expressions are hoisted out and
        // evaluated against each merged binding (left joined with right), so
        // they may reference variables bound on either side — mirroring the
        // main path's LeftJoin(P1, P2, F) translation over the same join.ts
        // primitives.
        const innerPatterns: Pattern[] = [];
        const filters: Expression[] = [];
        for (const inner of pattern.patterns) {
          if (inner.type === "filter") {
            filters.push(inner.expression);
          } else {
            innerPatterns.push(inner);
          }
        }
        const right = this.evaluateExistsGroup(innerPatterns, [{}], scope);
        return leftJoin(
          bindings,
          right,
          this.optionalExpressionFilter(filters, context),
          limits,
        ) as unknown as TermBinding[];
      }
      case "minus": {
        const right = this.evaluateExistsGroup(pattern.patterns, [{}], scope);
        return minus(bindings, right, limits) as unknown as TermBinding[];
      }
      case "union": {
        // Each branch evaluates independently over the graph scope; the union
        // is the multiset concatenation of the branches, naturally joined
        // with the incoming solutions — mirroring Join(P, Union(Q1, Q2)).
        const branchResults: TermBinding[][] = [];
        for (const branch of pattern.patterns) {
          branchResults.push(this.evaluateExistsGroup([branch], [{}], scope));
        }
        return innerJoin(
          bindings,
          branchResults.flat(),
          limits,
        ) as unknown as TermBinding[];
      }
      case "group":
        // A nested { ... } block recurses over the same scope, mirroring the
        // main path's group case.
        return this.evaluateExistsGroup(pattern.patterns, bindings, scope);
      case "query": {
        // A subquery inside EXISTS evaluates independently of the enclosing
        // solutions (SPARQL 1.1 §18.2.4: subqueries are evaluated first,
        // then joined), mirroring the main path's fresh SparqlEvaluator.
        // Its WHERE runs over the graph-scoped candidate snapshot with the
        // same synchronous exists machinery, and the select pipeline
        // (VALUES, grouping, aggregates, HAVING, ORDER BY, projection,
        // DISTINCT/REDUCED, OFFSET, LIMIT) runs exactly as it does for the
        // main path via the shared applySelectPipeline.
        const selectQuery = pattern as unknown as SelectQuery;
        const subContext: ExpressionEvaluationContext = {
          evaluateExists: (subPattern, solution) =>
            this.evaluateExistsScoped(subPattern, solution, scope),
          baseIri: baseIri ?? selectQuery.base,
          limits,
        };
        const subRaw = this.evaluateExistsGroup(
          selectQuery.where ?? [],
          [{}],
          scope,
        );
        // The synchronous EXISTS index is guaranteed prepared here — this
        // code only runs from evaluateExists, which guards on it — so
        // EXISTS in the subquery's projection/ORDER BY/HAVING resolves.
        const subResults = applySelectPipeline(
          subRaw,
          selectQuery,
          this.expressionEvaluator,
          subContext,
        );
        return innerJoin(
          bindings,
          subResults,
          limits,
        ) as unknown as TermBinding[];
      }
      default:
        throw new Error(
          `Unsupported graph pattern inside EXISTS: ` + patternType,
        );
    }
  }

  /**
   * optionalExpressionFilter composes OPTIONAL FILTER expressions into one
   * predicate so scriptc never has to compile an array of filter callbacks.
   */
  private optionalExpressionFilter(
    filters: Expression[],
    context: ExpressionEvaluationContext,
  ): BindingFilter | undefined {
    if (filters.length === 0) {
      return undefined;
    }
    return (binding: TermBinding) => {
      for (const expression of filters) {
        if (
          !this.expressionEvaluator.filterPasses(expression, binding, context)
        ) {
          return false;
        }
      }
      return true;
    };
  }

  /**
   * existsContext builds the expression evaluation context bound to the
   * current graph scope of a group evaluation, for FILTER / BIND / OPTIONAL
   * conditions evaluated inside it.
   */
  private existsContext(
    store: RdfSource<RdfQuad>,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): ExpressionEvaluationContext {
    const graph = resolveGraphScope(store);
    return {
      evaluateExists: (pattern: Pattern, solution: TermBinding) =>
        this.evaluateExists(pattern, solution, graph, baseIri, limits),
      baseIri,
      limits,
    };
  }

  /**
   * scopedExistsContext builds an expression context whose EXISTS hooks probe
   * an already graph-scoped candidate set, computed once per context instead
   * of re-filtering the snapshot for every solution. Callers gate on
   * expressionContainsExists first, so the EXISTS index is guaranteed
   * prepared — mirroring evaluateExistsScoped's reuse of the enclosing
   * call's candidates for the main-path FILTER / BIND / OPTIONAL conditions.
   */
  private scopedExistsContext(
    store: RdfSource<RdfQuad>,
    snapshot: ExistsSnapshot | null,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): ExpressionEvaluationContext {
    if (snapshot === null) {
      throw new Error(
        "EXISTS requires a prepared pattern index: call prepareExistsIndex() first",
      );
    }
    // The scoped candidates and index are captured once per context, so a
    // concurrent call's rebuild never swaps them mid-evaluation (issue #72).
    const scope = existsScope(
      snapshot,
      resolveGraphScope(store),
      baseIri,
      limits,
    );
    return {
      evaluateExists: (pattern: Pattern, solution: TermBinding) =>
        this.evaluateExistsScoped(pattern, solution, scope),
      baseIri,
      limits,
    };
  }

  /**
   * pipelineExistsContext builds a scoped expression context over the
   * default graph's candidates for the SELECT pipeline (projection / HAVING
   * / ORDER BY expressions). The caller must have prepared the EXISTS index
   * (the pipelineNeedsExistsIndex gate) — the guard mirrors evaluateExists —
   * and every solution then shares one candidate filter per query instead of
   * re-filtering the snapshot per expression evaluation.
   */
  public pipelineExistsContext(
    snapshot: ExistsSnapshot,
    limits?: ExecutionLimits,
  ): ExpressionEvaluationContext {
    const scope = existsScope(
      snapshot,
      defaultGraphInstance,
      undefined,
      limits,
    );
    return {
      evaluateExists: (pattern, solution) =>
        this.evaluateExistsScoped(pattern, solution, scope),
    };
  }

  /**
   * forStore returns a fresh BgpEvaluator over the given store view with the
   * same options, used by SparqlEvaluator to evaluate a query against its
   * FROM / FROM NAMED dataset.
   */
  public forStore(store: RdfSource<RdfQuad>): BgpEvaluator {
    return new BgpEvaluator(store, this.options);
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
  private async evaluateGroup(
    patterns: Pattern[],
    bindings: TermBinding[],
    store: RdfSource<RdfQuad>,
    stats: PatternStatistics,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    limits?.check();
    // Resolve the EXISTS snapshot once for this group and thread it down, so
    // every hook in the group shares one snapshot reference (issue #72). The
    // version cache makes repeated resolutions cheap for the sequential case.
    const snapshot = patternListContainsExists(patterns)
      ? await this.prepareExistsIndex(limits)
      : null;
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
      result = await this.evaluatePattern(
        pattern,
        result,
        store,
        snapshot,
        stats,
        baseIri,
        limits,
      );
    }
    for (const filterPattern of filters) {
      limits?.check();
      result = await this.evaluatePattern(
        filterPattern,
        result,
        store,
        snapshot,
        stats,
        baseIri,
        limits,
      );
    }
    // Materialize exactly once at the group boundary (an array result — the
    // single-pattern BGP fast path — passes through without a copy).
    return copyBindingsArray(result);
  }

  /**
   * evaluatePattern applies a single graph pattern to the current solutions.
   */
  private async evaluatePattern(
    pattern: Pattern,
    bindings: TermBinding[],
    store: RdfSource<RdfQuad>,
    snapshot: ExistsSnapshot | null,
    stats: PatternStatistics,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    switch (pattern.type) {
      case "bgp":
        return await this.joinBgp(
          pattern.triples,
          bindings,
          store,
          snapshot,
          stats,
          limits,
        );
      case "filter": {
        const context = expressionContainsExists(pattern.expression)
          ? this.scopedExistsContext(store, snapshot, baseIri, limits)
          : this.existsContext(store, baseIri, limits);
        return filterBindingsArray(
          bindings,
          (binding) =>
            this.expressionEvaluator.filterPasses(
              pattern.expression,
              binding,
              context,
            ),
          limits,
        );
      }
      case "optional": {
        // The OPTIONAL group's own FILTER expressions are hoisted out and
        // evaluated against each merged binding (left joined with right), so
        // they may reference variables bound on either side — matching the
        // SPARQL LeftJoin(P1, P2, F) translation.
        const innerPatterns: Pattern[] = [];
        const filters: Expression[] = [];
        for (const inner of pattern.patterns) {
          if (inner.type === "filter") {
            filters.push(inner.expression);
          } else {
            innerPatterns.push(inner);
          }
        }
        const right = await this.evaluateGroup(
          innerPatterns,
          [{}],
          store,
          stats,
          baseIri,
          limits,
        );
        const context = filters.some(expressionContainsExists)
          ? this.scopedExistsContext(store, snapshot, baseIri, limits)
          : this.existsContext(store, baseIri, limits);
        return leftJoin(
          bindings,
          right,
          this.optionalExpressionFilter(filters, context),
          limits,
        ) as unknown as TermBinding[];
      }
      case "minus": {
        const right = await this.evaluateGroup(
          pattern.patterns,
          [{}],
          store,
          stats,
          baseIri,
          limits,
        );
        return minus(bindings, right, limits) as unknown as TermBinding[];
      }
      case "union": {
        // Each branch evaluates independently over the graph; the union is
        // the multiset concatenation of the branches, naturally joined with
        // the incoming solutions — matching Join(P, Union(Q1, Q2)).
        const branchResults: TermBinding[][] = [];
        for (const branch of pattern.patterns) {
          branchResults.push(
            await this.evaluateGroup(
              [branch],
              [{}],
              store,
              stats,
              baseIri,
              limits,
            ),
          );
        }
        return innerJoin(
          bindings,
          branchResults.flat(),
          limits,
        ) as unknown as TermBinding[];
      }
      case "values": {
        // VALUES data blocks are a multiset of rows naturally joined with
        // the incoming solutions (Join(P, Values(...))): a row's shared
        // variables must agree with the binding it extends, and duplicate
        // rows survive as duplicates.
        return joinValues(bindings, pattern.values, limits);
      }
      case "bind": {
        // BIND is Extend(P, var, expr) per SPARQL 1.1 §18.2.2.2: the
        // expression is evaluated per solution and the variable bound; an
        // evaluation error or a variable already bound (from an outer
        // scope) leaves the solution unchanged.
        const context = expressionContainsExists(pattern.expression)
          ? this.scopedExistsContext(store, snapshot, baseIri, limits)
          : this.existsContext(store, baseIri, limits);
        return mapBindingsArray(bindings, (binding) => {
          const value = this.expressionEvaluator.evaluate(
            pattern.expression,
            binding,
            context,
          );
          if (
            value === undefined ||
            binding[pattern.variable.value] !== undefined
          ) {
            limits?.countWork(1);
            return binding;
          }
          const extended = { ...binding, [pattern.variable.value]: value };
          limits?.countRow(extended);
          return extended;
        });
      }
      case "graph": {
        // GRAPH <iri> evaluates the inner patterns against the named graph;
        // GRAPH ?g additionally enumerates every named graph in the store
        // and binds ?g to each. Both join naturally with the incoming
        // solutions. A fresh BgpEvaluator over the scoped store view keeps
        // the whole inner pipeline (joins, paths, OPTIONAL, MINUS, VALUES,
        // BIND, nested GRAPH) graph-scoped without any of them knowing.
        const graphName = pattern.name;
        // The type is read once as a plain string: after the guard the union
        // is exhausted, so there is no typed value left to read in the throw.
        const graphTermType: string = graphName.termType;
        if (graphTermType !== "NamedNode" && graphTermType !== "Variable") {
          throw new Error("Unsupported GRAPH name term type: " + graphTermType);
        }
        const graphTerms: RdfTerm[] = [];
        if (graphName.termType === "Variable") {
          for (const term of await namedGraphs(this.store, limits)) {
            graphTerms.push(term);
          }
        } else {
          graphTerms.push(sparqlTermToRdfTerm(graphName));
        }
        const results: TermBinding[] = [];
        const innerPatterns: Pattern[] = pattern.patterns ?? [
          {
            type: "bgp",
            triples: (pattern as unknown as { triples: Triple[] }).triples,
          },
        ];
        for (const graphTerm of graphTerms) {
          const scopedStore = new GraphScopedStore(
            store,
            requireQuadGraph(graphTerm),
          );
          const inner = await this.evaluateGroup(
            innerPatterns,
            [{}],
            scopedStore,
            stats,
            baseIri,
            limits,
          );
          for (const binding of inner) {
            if (graphName.termType === "Variable") {
              // Annotated because an unbound variable reads as undefined and
              // the native compiler (scriptc) lays out the declared type.
              const existing: RdfTerm | undefined = binding[graphName.value];
              if (existing !== undefined && !sameRdfTerm(existing, graphTerm)) {
                continue;
              }
              const extended = { ...binding, [graphName.value]: graphTerm };
              limits?.countRow(extended);
              results.push(extended);
            } else {
              results.push(binding);
            }
          }
        }
        return innerJoin(bindings, results, limits) as unknown as TermBinding[];
      }
      case "group": {
        const groupResult = await this.evaluateGroup(
          pattern.patterns,
          [{}],
          store,
          stats,
          baseIri,
          limits,
        );
        return innerJoin(
          bindings,
          groupResult,
          limits,
        ) as unknown as TermBinding[];
      }
      case "service": {
        const silent = Boolean(pattern.silent);
        try {
          const inner = await this.evaluateGroup(
            pattern.patterns,
            [{}],
            store,
            stats,
            baseIri,
            limits,
          );
          return innerJoin(bindings, inner, limits) as unknown as TermBinding[];
        } catch (err) {
          // SILENT hides a failing service, not a request that must stop.
          limits?.check();
          if (silent) return bindings;
          throw err;
        }
      }
      case "query": {
        const { SparqlEvaluator } =
          await import("@/evaluator/sparql-evaluator.ts");
        const subEvaluator = new SparqlEvaluator(store, this.options);
        const subResults = await subEvaluator.evaluateSelectTermBindings(
          pattern as unknown as import("@/parser/sparql-parser.ts").SelectQuery,
          baseIri,
          limits,
        );
        return innerJoin(
          bindings,
          subResults,
          limits,
        ) as unknown as TermBinding[];
      }
      default:
        throw new Error(
          `Unsupported graph pattern type: ${(pattern as Pattern).type}`,
        );
    }
  }

  /**
   * joinBgp joins the current solutions against the triples of one BGP
   * block, optionally reordering the triples by estimated join cost. The
   * written-order path returns the pattern chain as a lazy generator (issue
   * #74): each triple's join yields extended bindings one at a time, so the
   * intermediate per-pattern binding arrays are never held. The reordered
   * path keeps eager per-join materialization because the cost estimate
   * needs the current result set.
   */
  private async joinBgp(
    triples: Triple[],
    bindings: TermBinding[],
    store: RdfSource<RdfQuad>,
    snapshot: ExistsSnapshot | null,
    stats: PatternStatistics,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    // Reified-triple patterns (`<< s p o >>`, annotation `{| ... |}`) expand
    // into plain `rdf:reifies` triples before any scanning or reordering.
    const expanded = expandReifiedTriples(triples);
    const hasPath = expanded.some((triple) => isPropertyPath(triple.predicate));
    // When the EXISTS snapshot is prepared and its universe coincides with
    // this scope (see existsIndexForScope), join against the prebuilt index
    // instead of rebuilding one over each pattern's candidate bucket — the
    // snapshot is already indexed once per query, so the per-join build is
    // pure waste.
    const prebuiltIndex = this.existsIndexForScope(store, snapshot);
    if (this.reorderPatterns && expanded.length > 1 && !hasPath) {
      return await this.evaluateWithReordering(
        expanded,
        bindings,
        store,
        prebuiltIndex,
        stats,
        limits,
      );
    }
    // A single-pattern BGP has no chain to stream, so it takes the eager
    // array join (which is also measurably lighter than the generator for
    // the unselective full-scan case). Only a multi-pattern BGP composes
    // the lazy join chain, which streams the intermediate binding flow
    // instead of materializing an array per pattern.
    if (expanded.length === 1) {
      const triple = expanded[0];
      const input = bindings;
      if (isPropertyPath(triple.predicate)) {
        const entry = await scanPathEntry(
          store,
          triple.predicate,
          triple.subject,
          triple.object,
          limits,
        );
        return joinPathPattern(
          input,
          entry,
          limits,
        ) as unknown as TermBinding[];
      }
      const entry = await scanEntry(store, triple, limits);
      return joinTriplePattern(input, entry, prebuiltIndex, null, limits);
    }
    let result: TermBinding[] = bindings;
    for (const triple of expanded) {
      // Per-join cancellation checkpoint (issue #122): each BGP join is a
      // boundary, so an aborted request stops the chain at the next triple.
      limits?.check();
      if (isPropertyPath(triple.predicate)) {
        const entry = await scanPathEntry(
          store,
          triple.predicate,
          triple.subject,
          triple.object,
          limits,
        );
        result = joinPathPattern(
          result,
          entry,
          limits,
        ) as unknown as TermBinding[];
      } else {
        const entry = await scanEntry(store, triple, limits);
        result = joinTriplePattern(result, entry, prebuiltIndex, null, limits);
      }
    }
    return result;
  }

  /**
   * evaluateWithReordering scans every pattern once, then greedily joins the
   * pattern with the lowest estimated cost against the current bindings. The
   * estimate needs the full current result set, so each join materializes
   * here (the reordered path stays eager; the lazy chain applies to the
   * written-order path).
   * (Prior art: greedy selectivity-based BGP reordering and cost-based
   * join ordering — see BgpEvaluatorOptions.reorderPatterns:
   * {@link https://doi.org/10.1145/1367497.1367578 Stocker et al., "SPARQL Basic Graph Pattern Optimization Using Selectivity Estimation," WWW '08, ACM, 2008, pp. 595–604};
   * {@link https://doi.org/10.1145/582095.582099 Selinger et al., "Access Path Selection in a Relational Database Management System," SIGMOD '79, pp. 23–34}.)
   */
  private async evaluateWithReordering(
    triplePatterns: Triple[],
    bindings: TermBinding[],
    store: RdfSource<RdfQuad>,
    prebuiltIndex: QuadIndex | null,
    stats: PatternStatistics,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    const remaining = await scanEntries(store, triplePatterns, limits);
    // Resolve each pattern's statistics once for this BGP (cached by the
    // per-query source by pattern signature), never inside the join loop.
    const perEntryStats = await Promise.all(
      remaining.map((entry) => stats.statsFor(store, entry)),
    );

    let result: TermBinding[] = bindings;
    // The default estimator's costs are exactly the join-order search's
    // estimated model (planner piece 3, issue #130), so for small BGPs a
    // subset DP replaces the greedy stepwise choice with the globally
    // optimal order under that model. An injected custom estimator keeps
    // the greedy loop, which consults it per step with the real bindings.
    // A kind-tagged estimator narrows to its concrete class via the tag (the
    // estimatorKind field is the source of truth), so the DP path and the
    // greedy baseline path both call through a declared type instead of a
    // dynamic class cast/protocol fallback (issue #247).
    const baselineEstimator =
      this.estimator.estimatorKind === "baseline"
        ? (this.estimator as BaselineJoinCostEstimator)
        : null;
    if (baselineEstimator !== null && remaining.length <= DP_MAX_PATTERNS) {
      const order = searchBestJoinOrder(remaining, perEntryStats, {
        card: result.length,
        bound: boundVariables(result),
      });
      if (order !== null) {
        for (const index of order) {
          limits?.check();
          result = joinTriplePattern(
            result,
            remaining[index],
            prebuiltIndex,
            null,
            limits,
          );
        }
        return result;
      }
    }
    while (remaining.length > 0) {
      // Per-join cancellation checkpoint (issue #122): the greedy reorder
      // loop checks once per joined pattern.
      limits?.check();
      let bestIndex = 0;
      let bestCost = Number.POSITIVE_INFINITY;
      for (let index = 0; index < remaining.length; index++) {
        const pattern = remaining[index];
        limits?.countWork(result.length);
        const cost =
          baselineEstimator !== null
            ? estimateBaselineJoinCost(
                patternVariableName(pattern.subject),
                patternVariableName(pattern.predicate),
                patternVariableName(pattern.object),
                pattern.candidates.length,
                result,
                perEntryStats[index],
              )
            : this.estimator.estimateJoinCost(
                // Custom estimator: the interface call is statically dispatched
                // once the baseline arm is excluded by the kind tag.
                patternVariableName(pattern.subject),
                patternVariableName(pattern.predicate),
                patternVariableName(pattern.object),
                pattern.candidates.length,
                result.length,
                perEntryStats[index],
              );
        if (cost < bestCost) {
          bestCost = cost;
          bestIndex = index;
        }
      }
      const [chosen] = remaining.splice(bestIndex, 1);
      result = joinTriplePattern(result, chosen, prebuiltIndex, null, limits);
    }
    return result;
  }
}

/**
 * patternListContainsExists reports whether any pattern in the list (recursing
 * into OPTIONAL / MINUS / UNION / GRAPH / group bodies) contains an EXISTS or
 * NOT EXISTS expression. It drives prepareExistsIndex so the synchronous
 * EXISTS index is built exactly when a query needs it.
 */
export function patternListContainsExists(
  patterns: Pattern[] | undefined,
): boolean {
  return patterns?.some(patternContainsExists) ?? false;
}

function patternContainsExists(pattern: Pattern): boolean {
  switch (pattern.type) {
    case "bgp":
    case "values":
      return false;
    case "filter":
    case "bind":
      return expressionContainsExists(pattern.expression);
    case "optional":
    case "minus":
    case "union":
    case "graph":
    case "group": {
      // (The previous ternary here was mangled by precedence into `always []`,
      // silently missing EXISTS inside OPTIONAL/MINUS/UNION/GRAPH/group
      // bodies — the OPTIONAL-hoisted-filter path had to re-prepare the
      // index itself. GRAPH's shorthand form carries plain triples, which
      // cannot contain EXISTS, so only `patterns` is checked.)
      return patternListContainsExists(
        (pattern as { patterns?: Pattern[] }).patterns,
      );
    }
    case "query":
      return patternListContainsExists(
        (pattern as unknown as { where: Pattern[] }).where ?? [],
      );
    default:
      return false;
  }
}
