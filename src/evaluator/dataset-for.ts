import type { RdfSource, RdfQuad } from "@/parser/rdf-terms.ts";
import type { SelectQuery } from "@/parser/ast.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { buildDatasetStore } from "@/quad-store.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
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
