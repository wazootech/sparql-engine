import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { SCAN_WORK } from "@/evaluator/term-size.ts";
import { datasetStoreOf, type GraphScopedStore } from "@/graph-scoped-store.ts";
import type { RdfQuad, RdfQuadGraph, RdfSource } from "@/parser/rdf-terms.ts";
import { anyQuadViaStream } from "@/quad-store-stream.ts";
import { describedGraphs } from "@/query-dataset.ts";
import {
  asMemoryStore,
  asPendingChangesStore,
  storeKindOf,
} from "@/store-kind.ts";
import { sameRdfTerm, termKey } from "@/term/mod.ts";

/**
 * graphExists reports whether the graph of a scope is a named graph of the
 * dataset. RDF/JS stores have no empty graphs, so in a store it is one that
 * holds a quad. The scans already made answer when they can; otherwise this
 * reads until the first quad.
 */
export async function graphExists(
  scope: GraphScopedStore,
  limits?: ExecutionLimits,
): Promise<boolean> {
  const dataset = datasetStoreOf(scope);
  const graph = scope.graph();
  const described = describedGraphs(dataset);
  if (described !== null) {
    return described.some((name) => sameRdfTerm(name, graph));
  }
  const known = scope.knownGraphs.get(termKey(graph));
  if (known !== undefined) {
    return known;
  }
  const found = await holdsQuad(dataset, graph, limits);
  scope.knownGraphs.set(termKey(graph), found);
  return found;
}

function holdsQuad(
  dataset: RdfSource<RdfQuad>,
  graph: RdfQuadGraph,
  limits?: ExecutionLimits,
): boolean | Promise<boolean> {
  const kind = storeKindOf(dataset);
  if (kind === "memory") {
    limits?.countWork(SCAN_WORK);
    return asMemoryStore(dataset).scanSize(null, null, null, graph) > 0;
  }
  if (kind === "pending-changes") {
    return asPendingChangesStore(dataset).holdsQuad(graph);
  }
  return anyQuadViaStream(dataset, graph, () => true, limits);
}
