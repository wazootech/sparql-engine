/**
 * query-forms.ts holds what ASK, CONSTRUCT and DESCRIBE share with SELECT.
 */

import { buildDatasetStore } from "@/quad-store.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm, RdfSource, RdfQuad } from "@/parser/rdf-terms.ts";
import type {
  AskQuery,
  ConstructQuery,
  DescribeQuery,
  SelectQuery,
} from "@/parser/sparql-parser.ts";

/**
 * solutionsQuery is the SELECT * whose solutions an ASK, CONSTRUCT or DESCRIBE
 * query consumes, so every form applies the same solution modifiers and the
 * trailing VALUES clause (SPARQL 1.1 §18.2.4–§18.2.5).
 */
export function solutionsQuery(
  query: AskQuery | ConstructQuery | DescribeQuery,
): SelectQuery {
  return {
    type: "query",
    queryType: "SELECT",
    base: query.base,
    from: query.from,
    where: query.where,
    group: query.group,
    having: query.having,
    order: query.order,
    limit: query.limit,
    offset: query.offset,
    values: query.values,
    variables: [{ termType: "Wildcard", value: "*" }],
  };
}

/**
 * isTemplateTriple reports whether instantiated template terms may stand in
 * their positions: CONSTRUCT leaves any other triple out (SPARQL 1.1 §16.2).
 * RDF 1.2 allows a triple term only as an object.
 */
export function isTemplateTriple(
  subject: RdfTerm,
  predicate: RdfTerm,
  object: RdfTerm,
): boolean {
  const subjectFits =
    subject.termType === "NamedNode" || subject.termType === "BlankNode";
  const objectFits =
    object.termType !== "Variable" && object.termType !== "DefaultGraph";
  return subjectFits && predicate.termType === "NamedNode" && objectFits;
}

/**
 * datasetFor returns the RDF/JS source a query reads: the shared store, or
 * the materialized active dataset for a query with FROM / FROM NAMED clauses.
 */
export async function datasetFor(
  store: RdfSource<RdfQuad>,
  from: SelectQuery["from"],
  limits?: ExecutionLimits,
): Promise<RdfSource<RdfQuad>> {
  if (
    from === undefined ||
    (from.default.length === 0 && from.named.length === 0)
  ) {
    return store;
  }
  return await buildDatasetStore(
    store,
    from.default.map((term) => sparqlTermToRdfTerm(term)),
    from.named.map((term) => sparqlTermToRdfTerm(term)),
    limits,
  );
}
