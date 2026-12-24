import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { scanCovers, wholeGraph } from "@/evaluator/exists-scan.ts";
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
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
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * graphExists reports whether the graph of a scope is a named graph of the
 * dataset. RDF/JS stores have no empty graphs, so in a store it is one that
 * holds a quad. The reads already made answer when they can, the group's EXISTS
 * snapshot included; otherwise this reads until the first quad.
 */
export async function graphExists(
  scope: GraphScopedStore,
  snapshot: ExistsSnapshot | null,
  limits?: ExecutionLimits,
): Promise<boolean> {
  const dataset = datasetStoreOf(scope);
  const graph = scope.graph();
  const described = describedGraphs(dataset);
  if (described !== null) {
    return described.some((name) => sameRdfTerm(name, graph));
  }
  if (storeKindOf(dataset) === "memory") {
    limits?.countWork(SCAN_WORK);
    return asMemoryStore(dataset).scanSize(null, null, null, graph) > 0;
  }
  const held =
    scope.knownGraphs.holds(graph) ??
    snapshotHolds(snapshot, graph, limits) ??
    (await holdsQuad(dataset, graph, limits));
  scope.knownGraphs.note(graph, held);
  return held;
}

/**
 * snapshotHolds returns whether a snapshot shows that a graph holds a quad. It
 * shows that a graph has none only if it read all of that graph.
 */
function snapshotHolds(
  snapshot: ExistsSnapshot | null,
  graph: RdfQuadGraph,
  limits?: ExecutionLimits,
): boolean | undefined {
  if (snapshot === null) {
    return undefined;
  }
  limits?.countWork(snapshot.quads.length + snapshot.scans.length);
  if (snapshot.quads.some((item) => sameRdfTerm(item.graph, graph))) {
    return true;
  }
  const all = wholeGraph(graph);
  return snapshot.scans.some((scan) => scanCovers(scan, all))
    ? false
    : undefined;
}

function holdsQuad(
  dataset: RdfSource<RdfQuad>,
  graph: RdfQuadGraph,
  limits?: ExecutionLimits,
): boolean | Promise<boolean> {
  if (storeKindOf(dataset) === "pending-changes") {
    return asPendingChangesStore(dataset).holdsQuad(graph);
  }
  return anyQuadViaStream(dataset, graph, () => true, limits);
}
