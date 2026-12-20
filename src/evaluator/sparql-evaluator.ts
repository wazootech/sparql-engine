import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
  RdfSource,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type {
  AskQuery,
  ConstructQuery,
  DescribeQuery,
  Pattern,
  SelectQuery,
  SparqlQuery,
  Term as SparqlTerm,
} from "@/parser/sparql-parser.ts";
import type {
  SparqlAskResults,
  SparqlConstructResults,
  SparqlResponse,
  SparqlSelectResults,
} from "@/sparql-engine-interface.ts";
import { isTemplateTriple, solutionsQuery } from "@/evaluator/query-forms.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { triplesWork } from "@/evaluator/update-template.ts";
import { selectResults } from "@/evaluator/select-results.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { QUAD_BYTES } from "@/evaluator/term-size.ts";
import {
  BgpEvaluator,
  type BgpEvaluatorOptions,
} from "@/evaluator/bgp-evaluator.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import {
  applySelectPipeline,
  pipelineNeedsExistsIndex,
} from "@/evaluator/select-pipeline.ts";
import {
  buildDatasetStore,
  matchQuads,
  simplePredicate,
} from "@/quad-store.ts";
import { ExpressionEvaluator } from "@/evaluator/expression-evaluator.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";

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
    from: { default: SparqlTerm[]; named: SparqlTerm[] } | undefined,
    limits?: ExecutionLimits,
  ): Promise<BgpEvaluator> {
    const source = await this.datasetFor(from, limits);
    return source === this.store
      ? this.bgpEvaluator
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
    switch (query.type) {
      case "query":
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
      default:
        throw new Error(`Unsupported SPARQL operation type: ${query.type}`);
    }
  }

  public async evaluateSelectTermBindings(
    query: SelectQuery,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<TermBinding[]> {
    const evaluator = await this.bgpEvaluatorFor(query.from, limits);
    const rawBindings = await evaluator.evaluateBgp(
      query.where || [],
      baseIri,
      limits,
    );
    // Projection / HAVING / ORDER BY expressions share one default-graph
    // scoped candidate set across every solution (once per query) instead of
    // re-filtering the snapshot per expression evaluation. Only queries that
    // actually use EXISTS in the pipeline prepare the index.
    const needsPipelineExists = pipelineNeedsExistsIndex(query);
    const pipelineSnapshot = needsPipelineExists
      ? await evaluator.prepareExistsIndex(limits)
      : null;
    const effectiveBase = baseIri ?? query.base;
    const existsContext: ExpressionEvaluationContext = needsPipelineExists
      ? evaluator.pipelineExistsContext(pipelineSnapshot!, limits)
      : {
          evaluateExists: (pattern: Pattern, solution: TermBinding) =>
            evaluator.evaluateExists(
              pattern,
              solution,
              undefined,
              effectiveBase,
              limits,
            ),
        };
    // Assigned after construction: scriptc has no layout for a two-arm
    // conditional spread (one arm must be empty).
    existsContext.baseIri = effectiveBase;
    existsContext.limits = limits;
    limits?.check();
    // The post-BGP SELECT pipeline (VALUES, grouping/aggregates, HAVING,
    // ORDER BY, projection, DISTINCT/REDUCED, OFFSET/LIMIT) is shared with
    // the synchronous EXISTS subquery path — one implementation, two call
    // sites.
    return applySelectPipeline(
      rawBindings,
      query,
      this.expressionEvaluator,
      existsContext,
    );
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

  /**
   * datasetFor returns the RDF/JS source a query reads: the shared store, or
   * the materialized active dataset for a query with FROM / FROM NAMED clauses.
   */
  private async datasetFor(
    from: { default: SparqlTerm[]; named: SparqlTerm[] } | undefined,
    limits?: ExecutionLimits,
  ): Promise<RdfSource<RdfQuad>> {
    if (
      from === undefined ||
      (from.default.length === 0 && from.named.length === 0)
    ) {
      return this.store;
    }
    return await buildDatasetStore(
      this.store,
      from.default.map((term) => sparqlTermToRdfTerm(term)),
      from.named.map((term) => sparqlTermToRdfTerm(term)),
      limits,
    );
  }

  // See docs/05-testing.md for the Comunica version.
  /**
   * evaluateDescribe implements DESCRIBE (SPARQL 1.1 §16.4). The described
   * resources are the explicit IRIs from the DESCRIBE list plus, per
   * solution, the IRI/blank-node bindings of the listed variables — or of
   * every variable for DESCRIBE * — from the optional WHERE clause.
   * Literals are not describable. Each resource's description is its
   * outgoing arcs, the shape the Comunica parity oracle produces (the spec
   * leaves the description shape to the implementation); the result is an
   * RDF graph, so duplicates collapse.
   */
  private async evaluateDescribe(
    query: DescribeQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlConstructResults> {
    // A DESCRIBE with neither WHERE nor VALUES has no solutions to read.
    const bindings =
      query.where?.length || query.values?.length
        ? await this.formSolutions(query, limits)
        : [];

    const resources: RdfTerm[] = [];
    const described = new CountedKeys(limits);
    const collect = (term: RdfTerm | undefined): void => {
      if (
        term !== undefined &&
        (term.termType === "NamedNode" || term.termType === "BlankNode") &&
        described.add(limits?.termSize(term) ?? 0, () => termKey(term))
      ) {
        resources.push(term);
      }
    };
    for (const variable of query.variables) {
      const targetType: string = (variable as { termType: string }).termType;
      if (targetType === "NamedNode") {
        // DESCRIBE <iri> — the WHERE clause does not add resources.
        const iri = (variable as { value: string }).value;
        collect(DataFactory.namedNode(iri));
      } else if (variable.termType === "Variable") {
        const name = variable.value;
        for (const binding of bindings) {
          collect(binding[name]);
        }
      } else if (variable.termType === "Wildcard") {
        for (const binding of bindings) {
          for (const name of Object.keys(binding)) {
            collect(binding[name]);
          }
        }
      }
    }

    const source = await this.datasetFor(query.from, limits);
    const seen = new CountedKeys(limits);
    const graph: RdfQuad[] = [];
    for (const resource of resources) {
      const quads = await matchQuads(
        source,
        resource,
        null,
        null,
        null,
        limits,
      );
      for (const quad of quads) {
        limits?.countRows(1);
        const size = limits?.quadSize(quad) ?? 0;
        if (seen.add(size, () => quadDedupKey(quad))) {
          graph.push(quad);
        }
      }
    }
    return { quads: graph };
  }

  private async evaluateConstruct(
    query: ConstructQuery,
    limits?: ExecutionLimits,
  ): Promise<SparqlConstructResults> {
    if (!query.template) {
      return { quads: [] };
    }
    const bindings = await this.formSolutions(query, limits);

    // Reified-triple templates (`<< s p o >>`, annotation `{| ... |}`)
    // expand into a reifier blank node joined to its `rdf:reifies` triple
    // term, so the template instantiates the RDF 1.2 reifier representation.
    const template = expandReifiedTriples(query.template);
    const work = triplesWork(template);

    // SPARQL 1.1 §16.2: the CONSTRUCT result is an RDF graph — a set of
    // triples — so duplicate instantiations collapse. The template
    // instantiations are emitted per solution straight into the dedup set
    // (issue #74 lazy slice): the intermediate full-instantiation array is
    // never materialized, so peak holds the dedup key set plus the graph
    // instead of that plus every constructed quad.
    const seen = new CountedKeys(limits);
    const graph: RdfQuad[] = [];
    for (const binding of bindings) {
      // Blank nodes in a CONSTRUCT template are fresh per solution mapping
      // (SPARQL 1.1 §16.2.1): the parser expands RDF collections and _:b
      // template terms into shared labels, so remap them per binding.
      const bnodeMap = new Map<string, RdfBlankNode>();
      limits?.countWork(work);
      for (const t of template) {
        const s = this.resolveConstructTerm(t.subject, binding, bnodeMap);
        const p = this.resolveConstructTerm(
          simplePredicate(t.predicate),
          binding,
          bnodeMap,
        );
        const o = this.resolveConstructTerm(t.object, binding, bnodeMap);

        if (s && p && o && isTemplateTriple(s, p, o)) {
          const quad = DataFactory.quad(
            s as RdfQuadSubject,
            p as RdfQuadPredicate,
            o as RdfQuadObject,
          );
          limits?.countRows(1);
          if (seen.add(limits?.quadSize(quad) ?? 0, () => termKey(quad))) {
            limits?.countBytes(QUAD_BYTES);
            graph.push(quad);
          }
        }
      }
    }
    return { quads: graph };
  }

  private resolveConstructTerm(
    term: SparqlTerm,
    binding: TermBinding,
    bnodeMap: Map<string, RdfBlankNode>,
  ): RdfTerm | null {
    if (term.termType === "Variable") {
      const bound = binding[term.value];
      if (bound) {
        return bound;
      }
      return null;
    }
    if (term.termType === "BlankNode") {
      const existing = bnodeMap.get(term.value);
      if (existing !== undefined) {
        return existing;
      }
      const fresh = freshBlankNode();
      bnodeMap.set(term.value, fresh);
      return fresh;
    }
    if (term.termType === "Quad") {
      // A triple term in a template resolves its three positions recursively,
      // so embedded variables and nested quoted triples instantiate per
      // solution.
      const s = this.resolveConstructTerm(term.subject, binding, bnodeMap);
      const p = this.resolveConstructTerm(term.predicate, binding, bnodeMap);
      const o = this.resolveConstructTerm(term.object, binding, bnodeMap);
      if (!s || !p || !o || !isTemplateTriple(s, p, o)) {
        return null;
      }
      return DataFactory.quad(
        s as RdfQuadSubject,
        p as RdfQuadPredicate,
        o as RdfQuadObject,
      );
    }
    return sparqlTermToRdfTerm(term);
  }
}
