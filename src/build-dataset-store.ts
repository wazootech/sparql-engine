import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { quadTextBytes, STORED_QUAD_BYTES } from "@/evaluator/term-size.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStore,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-match.ts";
import { QueryDataset } from "@/query-dataset.ts";
import { DataFactory, termKey } from "@/term/mod.ts";
import { quadDedupKey, requireQuadGraph } from "@/term/quad-narrow.ts";

/**
 * buildDatasetStore materializes the SPARQL 1.1 active dataset for a query
 * with FROM / FROM NAMED clauses: the default graph is the merge of the
 * quads of every FROM graph (deduplicated, re-graphed to the default graph,
 * empty when no FROM is given), and the named graphs are exactly the FROM
 * NAMED graphs, including any the store has no quads for. Returning a real store means the
 * whole evaluation pipeline — BGP scans, property paths, GRAPH enumeration —
 * runs against the dataset with no special-casing; quads outside the
 * dataset simply do not exist in the view.
 */
export async function buildDatasetStore(
  store: RdfSource<RdfQuad>,
  from: readonly RdfTerm[],
  fromNamed: readonly RdfTerm[],
  limits?: ExecutionLimits,
): Promise<RdfStore> {
  const names = new Map(
    fromNamed.map((graph) => [termKey(graph), requireQuadGraph(graph)]),
  );
  const dataset = new QueryDataset([...names.values()]);
  const countStored = (item: RdfQuad): void => {
    if (limits?.measures === true) {
      const size = quadTextBytes(item);
      limits.countBytes(STORED_QUAD_BYTES + 2 * size);
      limits.countWork(4 + size / 8);
    }
  };
  const seen = new Set<string>();
  for (const graph of from) {
    const quads = await matchQuads(store, null, null, null, graph, limits);
    for (const item of quads) {
      countStored(item);
      const key = quadDedupKey(item);
      if (!seen.has(key)) {
        seen.add(key);
        dataset.addQuad(
          DataFactory.quad(
            item.subject,
            item.predicate,
            item.object,
            DataFactory.defaultGraph(),
          ),
        );
      }
    }
  }
  for (const graph of fromNamed) {
    const quads = await matchQuads(store, null, null, null, graph, limits);
    for (const item of quads) {
      countStored(item);
      dataset.addQuad(item);
    }
  }
  return dataset;
}
