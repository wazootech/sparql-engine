import { datasetFor } from "@/evaluator/query-forms.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { DescribeQuery } from "@/parser/sparql-parser.ts";
import type { SparqlConstructResults } from "@/sparql-engine-interface.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { matchQuads } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { termKey } from "@/term/mod.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";
import { DataFactory } from "@/term/data-factory.ts";

// See docs/05-testing.md for the Comunica version.
/**
 * describeResults implements DESCRIBE (SPARQL 1.1 §16.4). The described
 * resources are the explicit IRIs from the DESCRIBE list plus, per
 * solution, the IRI/blank-node bindings of the listed variables — or of
 * every variable for DESCRIBE * — from the optional WHERE clause.
 * Literals are not describable. Each resource's description is its
 * outgoing arcs, the shape the Comunica parity oracle produces (the spec
 * leaves the description shape to the implementation); the result is an
 * RDF graph, so duplicates collapse.
 */
export async function describeResults(
  query: DescribeQuery,
  bindings: readonly TermBinding[],
  store: RdfSource<RdfQuad>,
  limits?: ExecutionLimits,
): Promise<SparqlConstructResults> {
  const resources = describedResources(query, bindings, limits);
  const source = await datasetFor(store, query.from, limits);
  const seen = new CountedKeys(limits);
  const graph: RdfQuad[] = [];
  for (const resource of resources) {
    const quads = await matchQuads(source, resource, null, null, null, limits);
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

function describedResources(
  query: DescribeQuery,
  bindings: readonly TermBinding[],
  limits?: ExecutionLimits,
): RdfTerm[] {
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
  return resources;
}
