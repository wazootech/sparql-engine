import type { RdfQuad, RdfQuadGraph, RdfSource } from "@/parser/rdf-terms.ts";
import { storeKindOf } from "@/store-kind.ts";
import { MemoryStore } from "@/store/memory-store.ts";

/**
 * QueryDataset is the dataset that FROM / FROM NAMED or USING / USING NAMED
 * describes. It has one named graph per FROM NAMED clause (SPARQL 1.1 §13.2),
 * so it keeps their names: quads alone cannot show an empty graph.
 */
export class QueryDataset extends MemoryStore {
  /** graphNames holds the distinct FROM NAMED graphs, empty ones included. */
  public readonly graphNames: RdfQuadGraph[];

  public constructor(graphNames: RdfQuadGraph[]) {
    super();
    this.graphNames = graphNames;
  }
}

/**
 * describedGraphs returns the named graphs of a dataset the request described,
 * or null for a store, whose named graphs are those that hold a quad.
 */
export function describedGraphs(
  source: RdfSource<RdfQuad>,
): RdfQuadGraph[] | null {
  // Another store may have a graphNames of its own.
  if (storeKindOf(source) !== "memory") {
    return null;
  }
  const names = (source as { graphNames?: unknown }).graphNames;
  return names === undefined ? null : (source as QueryDataset).graphNames;
}
