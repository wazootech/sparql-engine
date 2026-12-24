import type { RdfQuad, RdfQuadGraph, RdfSource } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";

/** QUERY_DATASET is a value that no store of a caller has by accident. */
const QUERY_DATASET = "@wazootech/sparql-engine/query-dataset";

/**
 * QueryDataset is the dataset that FROM / FROM NAMED or USING / USING NAMED
 * describes. It has one named graph per FROM NAMED clause (SPARQL 1.1 §13.2),
 * so it keeps their names: quads alone cannot show an empty graph.
 */
export class QueryDataset extends MemoryStore {
  /** datasetKind marks a QueryDataset, which another store never claims. */
  public readonly datasetKind = QUERY_DATASET;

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
  const kind = (source as { datasetKind?: unknown }).datasetKind;
  return kind === QUERY_DATASET ? (source as QueryDataset).graphNames : null;
}
