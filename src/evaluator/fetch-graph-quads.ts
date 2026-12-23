import type { RdfQuad } from "@/parser/rdf-terms.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { matchQuads } from "@/quad-store.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { GraphRef } from "@/evaluator/graph-ref.ts";
import { DataFactory } from "@/term/data-factory.ts";
import type { UpdateState } from "@/evaluator/apply-operation.ts";

const { quad, defaultGraph } = DataFactory;

/** fetchGraphQuads reads the quads selected by an update graph reference. */
export async function fetchGraphQuads(
  state: UpdateState,
  graphRef: GraphRef,
  limits?: ExecutionLimits,
): Promise<RdfQuad[]> {
  if (!graphRef) return [];
  const graph = graphRef.default
    ? defaultGraph()
    : graphRef.name
      ? sparqlTermToRdfTerm(graphRef.name)
      : null;
  if (graph === null && !graphRef.named && !graphRef.all) return [];
  const quads = await matchQuads(state.source, null, null, null, graph, limits);
  return graph === null && graphRef.named
    ? quads.filter((q) => q.graph.termType !== "DefaultGraph")
    : quads;
}

/** applyClear removes the selected graph contents. */
export async function applyClear(
  state: UpdateState,
  graphRef: GraphRef,
  remove: (item: RdfQuad) => unknown,
  limits?: ExecutionLimits,
): Promise<void> {
  for (const item of await fetchGraphQuads(state, graphRef, limits)) {
    remove(item);
  }
}

/** addQuads copies quads to the destination graph. */
export function addQuads(
  sourceQuads: RdfQuad[],
  destRef: GraphRef,
  add: (item: RdfQuad) => unknown,
): void {
  const destGraphTerm =
    !destRef || destRef.default
      ? defaultGraph()
      : destRef.name
        ? sparqlTermToRdfTerm(destRef.name)
        : defaultGraph();
  for (const q of sourceQuads) {
    add(quad(q.subject, q.predicate, q.object, destGraphTerm));
  }
}

/** sameGraphRef compares the source and destination of a graph transfer. */
export function sameGraphRef(a: GraphRef, b: GraphRef): boolean {
  if (a.default && b.default) {
    return true;
  }
  if (a.name && b.name) {
    return sameRdfTerm(
      sparqlTermToRdfTerm(a.name),
      sparqlTermToRdfTerm(b.name),
    );
  }
  return false;
}
