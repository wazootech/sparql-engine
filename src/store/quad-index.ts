import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { indexPosition, unindexPosition } from "@/store/index-position.ts";
import { termKey } from "@/term/mod.ts";

/**
 * joinQuadKey renders the deterministic dedup key for a stored quad from its
 * four already-computed position keys. Unlike `termKey`, which treats a quad
 * as an RDF 1.2 triple term (identity without a graph), quad identity in a
 * dataset includes the graph, so two quads that differ only by graph must not
 * collide. Callers compute each position key once and reuse it for the dedup
 * key and the positional index.
 */
function joinQuadKey(
  subjectKey: string,
  predicateKey: string,
  objectKey: string,
  graphKey: string,
): string {
  return subjectKey + "|" + predicateKey + "|" + objectKey + "|" + graphKey;
}

/** QuadIndex maintains canonical quads and their four lookup buckets. */
export class QuadIndex {
  private readonly quads: Map<string, RdfQuad> = new Map();
  private readonly bySubject: Map<string, RdfQuad[]> = new Map();
  private readonly byPredicate: Map<string, RdfQuad[]> = new Map();
  private readonly byObject: Map<string, RdfQuad[]> = new Map();
  private readonly byGraph: Map<string, RdfQuad[]> = new Map();
  get size(): number {
    return this.quads.size;
  }

  values(): RdfQuad[] {
    return [...this.quads.values()];
  }

  add(quad: RdfQuad): void {
    const subjectKey = termKey(quad.subject);
    const predicateKey = termKey(quad.predicate);
    const objectKey = termKey(quad.object);
    const graphKey = termKey(quad.graph);
    const key = joinQuadKey(subjectKey, predicateKey, objectKey, graphKey);
    // Re-adding an existing quad keeps the canonical map (and the indexes)
    // unchanged; only genuinely new quads are indexed.
    if (!this.quads.has(key)) {
      this.quads.set(key, quad);
      indexPosition(this.bySubject, subjectKey, quad);
      indexPosition(this.byPredicate, predicateKey, quad);
      indexPosition(this.byObject, objectKey, quad);
      indexPosition(this.byGraph, graphKey, quad);
    }
  }
  remove(quad: RdfQuad): void {
    const subjectKey = termKey(quad.subject);
    const predicateKey = termKey(quad.predicate);
    const objectKey = termKey(quad.object);
    const graphKey = termKey(quad.graph);
    const key = joinQuadKey(subjectKey, predicateKey, objectKey, graphKey);
    // The caller may pass an equal quad it built; the buckets hold ours.
    const stored = this.quads.get(key);
    if (stored !== undefined) {
      this.quads.delete(key);
      unindexPosition(this.bySubject, subjectKey, stored);
      unindexPosition(this.byPredicate, predicateKey, stored);
      unindexPosition(this.byObject, objectKey, stored);
      unindexPosition(this.byGraph, graphKey, stored);
    }
  }
  /**
   * smallestBucket returns the fewest indexed quads that hold every match, or
   * null when no position is constrained.
   */
  smallestBucket(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): RdfQuad[] | null {
    let smallest: RdfQuad[] | null = null;
    const consider = (
      index: Map<string, RdfQuad[]>,
      term: RdfTerm | null | undefined,
    ): void => {
      if (term != null) {
        // A constrained position with no indexed quads means nothing matches.
        const bucket = index.get(termKey(term)) ?? [];
        if (smallest === null || bucket.length < smallest.length) {
          smallest = bucket;
        }
      }
    };
    consider(this.bySubject, subject);
    consider(this.byPredicate, predicate);
    consider(this.byObject, object);
    consider(this.byGraph, graph);
    return smallest;
  }
}
