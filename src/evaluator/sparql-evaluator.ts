import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type {
  AskQuery,
  ConstructQuery,
  DescribeQuery,
  SelectQuery,
  SparqlQuery,
} from "@/parser/sparql-parser.ts";
import type {
  SparqlAskResults,
  SparqlConstructResults,
  SparqlResponse,
  SparqlSelectResults,
} from "@/sparql-engine-interface.ts";
import { datasetFor, solutionsQuery } from "@/evaluator/query-forms.ts";
import { selectResults } from "@/evaluator/select-results.ts";
import {
  BgpEvaluator,
  type BgpEvaluatorOptions,
} from "@/evaluator/bgp-evaluator.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { ExpressionEvaluator } from "@/evaluator/expression-evaluator.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { constructResults } from "@/evaluator/construct-results.ts";
import { describeResults } from "@/evaluator/describe-results.ts";
import { selectBindings } from "@/evaluator/select-bindings.ts";

/** SparqlEvaluatorOptions configures SparqlEvaluator and every evaluator it creates. */
export type SparqlEvaluatorOptions = BgpEvaluatorOptions;

/**
 * SparqlEvaluator processes parsed SPARQL AST queries against an RDFJS store.
 */
export class SparqlEvaluator {
  private readonly bgpEvaluator: BgpEvaluator;

  /** expressionEvaluator evaluates ORDER BY expressions against solutions. */
  private readonly expressionEvaluator: ExpressionEvaluator;

  private readonly store: RdfSource<RdfQuad>;

  public constructor(
    store: RdfSource<RdfQuad>,
    options: SparqlEvaluatorOptions = {},
  ) {
    this.store = store;
    this.expressionEvaluator = new ExpressionEvaluator(options);
    this.bgpEvaluator = new BgpEvaluator(store, options);
  }

  /**
   * bgpEvaluatorFor returns the evaluator for a query's WHERE clause: the
   * shared one when the query has no FROM / FROM NAMED clauses, otherwise a
   * fresh evaluator over the materialized active dataset (SPARQL 1.1 §13.1:
   * FROM graphs merge into the default graph, FROM NAMED graphs become the
   * dataset's named graphs).
   */
  private async bgpEvaluatorFor(
    from: SelectQuery["from"],
    limits?: ExecutionLimits,
  ): Promise<BgpEvaluator> {
    const source = await datasetFor(this.store, from, limits);
    return source === this.store
      ? this.bgpEvaluator.forRequest()
      : this.bgpEvaluator.forStore(source);
  }

  /**
   * evaluateQuery processes a parsed SPARQL query and produces a typed SparqlResponse.
   * The optional limits stop evaluation when the request is aborted or reaches
   * one of them; the engine's execute() also races the end of the request.
   */
  public async evaluateQuery(
    query: SparqlQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlResponse> {
    if (query.type !== "query") {
      throw new Error(`Unsupported SPARQL operation type: ${query.type}`);
    }
    switch (query.queryType) {
      case "SELECT":
        return {
          kind: "select",
          data: await this.evaluateSelect(query, limits),
        };
      case "ASK":
        return { kind: "ask", data: await this.evaluateAsk(query, limits) };
      case "CONSTRUCT":
        return {
          kind: "construct",
          data: await this.evaluateConstruct(query, limits),
        };
      case "DESCRIBE":
        return {
          kind: "construct",
          data: await this.evaluateDescribe(query, limits),
        };
      default:
        throw new Error(
          `Unsupported query type: ${
            (query as { queryType?: string }).queryType
          }`,
        );
    }
  }

  public async evaluateSelectTermBindings(
    query: SelectQuery,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    const evaluator = await this.bgpEvaluatorFor(query.from, limits);
    return selectBindings(query, evaluator, this.expressionEvaluator, {
      baseIri,
      limits,
    });
  }

  private async evaluateSelect(
    query: SelectQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlSelectResults> {
    const termBindings = await this.evaluateSelectTermBindings(
      query,
      query.base,
      limits,
    );
    return selectResults(query, termBindings, limits);
  }

  private async evaluateAsk(
    query: AskQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlAskResults> {
    const bindings = await this.formSolutions(query, limits);
    return {
      head: { link: null },
      boolean: bindings.length > 0,
    };
  }

  /** formSolutions evaluates the solutions of a query form other than SELECT. */
  private formSolutions(
    query: AskQuery | ConstructQuery | DescribeQuery,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    return this.evaluateSelectTermBindings(
      solutionsQuery(query),
      query.base,
      limits,
    );
  }

  private async evaluateDescribe(
    query: DescribeQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlConstructResults> {
    // A DESCRIBE with neither WHERE nor VALUES has no solutions to read.
    const bindings =
      query.where?.length || query.values?.length
        ? await this.formSolutions(query, limits)
        : [];
    return describeResults(query, bindings, this.store, limits);
  }

  private async evaluateConstruct(
    query: ConstructQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlConstructResults> {
    if (!query.template) {
      return { quads: [] };
    }
    const bindings = await this.formSolutions(query, limits);
    return constructResults(query.template, bindings, limits);
  }
}
