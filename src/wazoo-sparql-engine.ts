import type { RdfQuad, RdfStore } from "@/parser/rdf-terms.ts";
import type {
  ExplainRequest,
  SparqlEngineInterface,
  SparqlRequest,
  SparqlResponse,
} from "@/sparql-engine-interface.ts";
import type { LoadPolicy } from "@/evaluator/load-policy.ts";
import { explainWhere } from "@/evaluator/explain-where.ts";
import { requestScope } from "@/evaluator/request-scope.ts";
import type { QueryPlan } from "@/planner/query-plan.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import type { SparqlQuery } from "@/parser/ast.ts";
import { SparqlEvaluator } from "@/evaluator/sparql-evaluator.ts";
import { UpdateEvaluator } from "@/evaluator/update-evaluator.ts";
import type { IriFunctionMap } from "@/evaluator/expression-evaluator.ts";
import type { PatternCompiler } from "@/evaluator/pattern-compiler.ts";
import type { JoinCostEstimator } from "@/planner/join-cost-estimator.ts";

export type {
  IriFunction,
  IriFunctionMap,
} from "@/evaluator/expression-evaluator.ts";

/**
 * WazooSparqlTransaction is the minimal write contract the engine uses for updates.
 * It mirrors the structural shape of @worlds/sdk's Transaction so durable
 * backends can pass their existing transaction objects.
 */
export interface WazooSparqlTransaction {
  /** add buffers a single quad for insertion on the next commit. */
  add(quad: RdfQuad): unknown;

  /** delete buffers a single quad for deletion on the next commit. */
  delete(quad: RdfQuad): unknown;

  /**
   * commit persists the buffered patch. A value it resolves with is returned
   * as the update response's `commit`.
   */
  commit(): Promise<unknown>;

  /** rollback discards any uncommitted insertions and deletions. */
  rollback(): void;
}

/**
 * WazooSparqlEngineOptions configures WazooSparqlEngine.
 */
export interface WazooSparqlEngineOptions {
  /** store is the RDFJS store to execute queries on. */
  store: RdfStore;

  /**
   * createTransaction is an optional factory to create a transaction for SPARQL
   * UPDATEs. When provided, every update runs through one atomic transaction.
   * When omitted, updates are applied directly to the store, which must then
   * implement addQuad/removeQuad (as MemoryStore does).
   */
  createTransaction?: () => WazooSparqlTransaction;

  /**
   * reorderPatterns statically sorts BGP triple patterns by selectivity
   * (constant count) before joining, so the most selective pattern runs
   * first. Defaults to true. Disabling it preserves written order exactly.
   */
  reorderPatterns?: boolean;

  /**
   * functions registers custom IRI functions (SPARQL 1.1 §17.4.3.1): a map
   * from function IRI to evaluator, injected like Comunica's function
   * factory. A registered function receives its evaluated arguments and
   * returns a term, or undefined for a type error (FILTER drops the row,
   * ORDER BY sorts it lowest). Unregistered IRIs keep raising
   * "Unsupported SPARQL expression: functionCall".
   */
  functions?: IriFunctionMap;

  /**
   * compilePattern prepares the patterns of REGEX and REPLACE, in queries and
   * updates. By default they are JavaScript regular expressions. Pass another
   * matcher to choose the pattern syntax or how long a match may take; see
   * PatternCompiler.
   */
  compilePattern?: PatternCompiler;

  /**
   * estimator supplies the BGP join-cost estimator (see JoinCostEstimator);
   * defaults to the baseline formula, whose costs match the DP join-order
   * search (issue #130) — small BGPs get the globally optimal order, larger
   * ones the greedy stepwise choice. An injected custom estimator keeps the
   * greedy loop. Only affects join order, never results.
   */
  estimator?: JoinCostEstimator;

  /**
   * readTextFile reads a local file for `LOAD <file://...>`. Defaults to
   * Deno's reader under Deno; elsewhere (Node, Bun, native builds) pass
   * one, e.g. `(path) => readFile(path, "utf8")` from `node:fs/promises`.
   */
  readTextFile?: (path: string) => Promise<string>;

  /**
   * loadPolicy governs `LOAD <http(s)://...>`. Absent, remote LOAD is
   * denied; pass allowedHosts to opt in (see LoadPolicy).
   */
  loadPolicy?: LoadPolicy;
}

/**
 * WazooSparqlEngine is the Wazoo SPARQL 1.1 & 1.2 engine over RDFJS Store sources.
 */
export class WazooSparqlEngine implements SparqlEngineInterface {
  private readonly parser: SparqlParser;
  private readonly evaluator: SparqlEvaluator;
  private readonly updateEvaluator: UpdateEvaluator;
  /**
   * Bounded cache of parsed queries keyed by the exact request string.
   * Parsing measured ~40% of a sub-millisecond execute, and the AST is only
   * ever read by the evaluators (never mutated), so repeated queries reuse
   * the parse. Map preserves insertion order, giving cheap FIFO eviction.
   */
  private readonly queryCache = new Map<string, SparqlQuery>();
  private static readonly QUERY_CACHE_MAX = 128;

  public constructor(private readonly options: WazooSparqlEngineOptions) {
    this.parser = new SparqlParser();
    this.evaluator = new SparqlEvaluator(options.store, options);
    this.updateEvaluator = new UpdateEvaluator(options);
  }

  /**
   * execute runs a SPARQL query/update against the configured store,
   * enforcing timeoutMs and signal (issue #122): the request promise
   * rejects on timeout or abort (Comunica's end-of-request shape), and the
   * composed signal is threaded through the evaluator so cancellation also
   * lands at the next check inside the evaluator. maxRows and a given
   * timeoutMs are enforced there too, while rows are being produced.
   */
  public execute(request: SparqlRequest): Promise<SparqlResponse> {
    return this.run(request);
  }

  /**
   * explain traces query planning without returning results. With `analyze` it
   * runs the whole query and counts what that took. Updates are refused.
   */
  public async explain(request: ExplainRequest): Promise<QueryPlan> {
    const plan: QueryPlan = { patterns: [], warnings: [] };
    if (request.analyze) {
      plan.work = { storeReads: 0, quadsRead: 0, rowsBuilt: 0 };
    }
    await this.run(request, plan);
    return plan;
  }

  private async run(
    request: SparqlRequest,
    plan?: QueryPlan,
  ): Promise<SparqlResponse> {
    const scope = requestScope(request);
    const { limits, abortPromise } = scope;
    try {
      const raw = request.query;
      const baseIri = request.baseIri;
      // The parse depends on the base (the grammar resolves prefix IRIs and
      // records query.base from it), so the cache key carries it.
      const cacheKey = baseIri === undefined ? raw : `${raw}\u0000${baseIri}`;
      let ast = this.queryCache.get(cacheKey);
      if (ast === undefined) {
        ast = this.parser.parse(
          raw,
          baseIri === undefined ? undefined : { baseIRI: baseIri },
        );
        this.queryCache.set(cacheKey, ast);
        if (this.queryCache.size > WazooSparqlEngine.QUERY_CACHE_MAX) {
          // Oldest key wins the eviction: Map iteration is insertion-ordered,
          // and the first key is taken directly (scriptc has no layout for
          // keys().next()).
          let oldest: string | undefined;
          for (const key of this.queryCache.keys()) {
            oldest = key;
            break;
          }
          if (oldest !== undefined) {
            this.queryCache.delete(oldest);
          }
        }
      }
      if (plan) {
        if (ast.type === "update")
          throw new Error("explain only accepts read queries");
        limits.plan = plan;
        if (plan.work !== undefined) {
          await Promise.race([
            this.evaluator.evaluateQuery(ast, limits),
            abortPromise,
          ]);
          plan.work.storeReads = limits.storeReads;
          plan.work.quadsRead = limits.quadsRead;
          plan.work.rowsBuilt = limits.rowsBuilt();
          return { kind: "void" };
        }
        await Promise.race([
          explainWhere(this.evaluator, ast, limits),
          abortPromise,
        ]);
        return { kind: "void" };
      }
      if (ast.type === "update") {
        // The parser folds the request base into the AST when the query has
        // no BASE directive, so ast.base is the effective base either way.
        const commit = await Promise.race([
          this.updateEvaluator.executeUpdate(ast, ast.base ?? baseIri, limits),
          abortPromise,
        ]);
        return commit === undefined
          ? { kind: "void" }
          : { kind: "void", commit };
      }
      return await Promise.race([
        this.evaluator.evaluateQuery(ast, limits),
        abortPromise,
      ]);
    } finally {
      scope.close();
    }
  }
}
