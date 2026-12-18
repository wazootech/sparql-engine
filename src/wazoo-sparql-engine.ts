import type { RdfQuad, RdfStore } from "@/parser/rdf-terms.ts";
import type {
  SparqlEngineInterface,
  SparqlRequest,
  SparqlResponse,
} from "@/sparql-engine-interface.ts";
import type { LoadPolicy } from "@/evaluator/load-policy.ts";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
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

// See docs/05-testing.md for the Comunica version.
/** Default SPARQL query timeout in milliseconds (matches Comunica). */
const DEFAULT_SPARQL_TIMEOUT_MS = 30_000;

/**
 * abortReasonForSignal maps an aborted signal to the request's rejection
 * error: the signal's own reason when it is an Error, else a clear abort
 * error. The timeout aborts the engine controller with the exact Comunica
 * message ("SPARQL query timed out"), so both the end-of-request race and
 * the per-boundary checks surface the same error.
 */
function abortReasonForSignal(signal: AbortSignal | undefined): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new Error("SPARQL query aborted");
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
  public async execute(request: SparqlRequest): Promise<SparqlResponse> {
    // One controller composes the timeout and the caller's signal; aborting
    // it with an Error reason makes both the race and the boundary checks
    // throw the identical message. A manual timer (not AbortSignal.timeout)
    // is cleared on completion, so a fast query never leaves a pending
    // 30-second timer holding the process open.
    const controller = new AbortController();
    const limits = new ExecutionLimits({
      maxRows: request.maxRows,
      timeoutMs: request.timeoutMs,
      defaultTimeoutMs: DEFAULT_SPARQL_TIMEOUT_MS,
      signal: controller.signal,
    });
    const timeoutMs = request.timeoutMs ?? DEFAULT_SPARQL_TIMEOUT_MS;
    const timer = setTimeout(() => {
      controller.abort(new SparqlLimitError("time", timeoutMs));
    }, timeoutMs);
    const callerSignal = request.signal;
    const onCallerAbort = (): void => {
      controller.abort(abortReasonForSignal(callerSignal));
    };
    if (callerSignal !== undefined) {
      if (callerSignal.aborted) {
        onCallerAbort();
      } else {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    const signal = controller.signal;
    // The end-of-request reject race (Comunica's shape): whichever fires
    // first — the evaluation's own error, the timeout, or the caller's
    // abort — settles the request promise.
    const abortPromise = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(abortReasonForSignal(signal));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(abortReasonForSignal(signal)),
        { once: true },
      );
    });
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
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }
}
