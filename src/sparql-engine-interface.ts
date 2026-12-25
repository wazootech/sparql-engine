import type { QueryPlan } from "@/planner/query-plan.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";

/**
 * SparqlEngineInterface executes raw SPARQL queries/updates against a data adapter.
 */
export interface SparqlEngineInterface {
  /** explain reports the join plan on engines that support inspection. */
  explain?(request: ExplainRequest): Promise<QueryPlan>;

  /**
   * execute fires a SPARQL request and returns a strongly typed response.
   *
   * @param request contains the raw query string and execution settings.
   */
  execute(request: SparqlRequest): Promise<SparqlResponse>;
}

/**
 * SparqlRequest is the request type for evaluating SPARQL operations.
 */
export interface SparqlRequest {
  /** The raw SPARQL query string. */
  query: string;

  /** Base IRI for the query execution. */
  baseIri?: string;

  /**
   * Query timeout in milliseconds (defaults to 30 seconds). The request rejects
   * with a SparqlLimitError of kind `time`. The timeout, the default included,
   * is checked while the request evaluates, so work that never yields stops
   * too. Set maxRows too when you run queries you didn't write.
   */
  timeoutMs?: number;

  /**
   * maxRows is the most rows the request may produce while it is evaluated.
   * There is no limit by default. The request rejects with a SparqlLimitError
   * of kind `rows` on the first row past the limit.
   *
   * It is one total for the whole request, not the size of the result. Each
   * solution that a triple pattern, a join, BIND or VALUES builds counts, and
   * so does each node a property path reaches and each triple built by
   * CONSTRUCT, DESCRIBE or an update, or found by an update to delete.
   * Subqueries and EXISTS count too. FILTER, MINUS, grouping, sorting and
   * projection add no rows.
   *
   * It also sets how much the request may read, hold and compute, in proportion
   * to maxRows. A request over long text, wide rows or many more triples than it
   * returns can reach the limit with fewer rows.
   */
  maxRows?: number;

  /**
   * signal aborts the request: the execute promise rejects (with the
   * signal's reason when it is an Error, else a generic abort error) and
   * the evaluation is cancelled at its next check. The
   * engine composes it with the timeout — whichever fires first wins.
   */
  signal?: AbortSignal;
}

/** ExplainRequest is a SparqlRequest with options of `explain`. */
export interface ExplainRequest extends SparqlRequest {
  /**
   * analyze runs the whole query and adds what it did to the plan: `rows` on
   * each pattern, and `work` for the request. The limits apply as in `execute`.
   */
  analyze?: boolean;
}

/**
 * SparqlResponse is the encapsulated response wrapping typed result packets.
 */
export type SparqlResponse =
  | { kind: "select"; data: SparqlSelectResults }
  | { kind: "ask"; data: SparqlAskResults }
  | { kind: "construct"; data: SparqlConstructResults }
  | {
      kind: "void";
      /**
       * commit is what the update's transaction commit resolved with, such as
       * a backend's commit result. Absent when it resolved with nothing.
       */
      commit?: unknown;
    };

/**
 * SparqlAskResults is the specific format for an ASK boolean query.
 */
export interface SparqlAskResults {
  head: {
    link?: Array<string> | null;
  };
  boolean: boolean;
}

/**
 * SparqlSelectResults is the tabular format returned by SELECT queries.
 */
export interface SparqlSelectResults {
  head: {
    vars: Array<string>;
    link?: Array<string> | null;
  };
  results: {
    bindings: Array<SparqlBinding>;
  };
}

/**
 * SparqlConstructResults is the quad stream returned by CONSTRUCT/DESCRIBE queries.
 */
export interface SparqlConstructResults {
  quads: Array<RdfQuad>;
}

/**
 * SparqlValue is a specific value bound to a variable within a SPARQL result
 * binding.
 */
export type SparqlValue =
  | { type: "uri"; value: string }
  | { type: "bnode"; value: string }
  | {
      type: "literal";
      value: string;
      "xml:lang"?: string;
      /** Base direction ("ltr"/"rtl") of an RDF 1.2 directional language-tagged literal, per the SPARQL 1.2 results JSON/XML formats. */
      "its:dir"?: "ltr" | "rtl";
      datatype?: string;
    }
  | {
      type: "triple";
      value: {
        subject: SparqlValue;
        predicate: SparqlValue;
        object: SparqlValue;
      };
    };

/**
 * SparqlBinding is a map associating specific variable identifiers to resolved values.
 */
export type SparqlBinding = Record<string, SparqlValue>;
