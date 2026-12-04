import type {
  RdfQuad,
  RdfQuadGraph,
  RdfStore,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { indexPosition, unindexPosition } from "@/store/index-position.ts";
import { MemoryStream, subscribeQuadData } from "@/store/quad-stream.ts";
import { sameRdfTerm, termKey } from "@/term/mod.ts";
import { DataFactory } from "@/term/data-factory.ts";

export { MemoryStream };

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

/**
 * MemoryStore is a minimal, zero-dependency in-memory RDF/JS Store used to
 * materialize FROM and FROM NAMED datasets (and transient update
 * materializations) inside the engine. Every quad is held once in a canonical
 * map keyed by all four positions and mirrored into four positional indexes
 * (subject / predicate / object / graph), so match scans only the smallest
 * constrained bucket instead of the whole store.
 *
 * Prior art: the mirror-into-per-position-indexes design (any pattern
 * resolves through one bucket rather than a full scan) is the RDF-store
 * index pattern of RDF-3X and Hexastore, and probing the smallest
 * constrained bucket is System R-style access-path selection.
 * @see {@link https://doi.org/10.14778/1453856.1453927 Neumann & Weikum, "RDF-3X: A RISC-Style Engine for RDF," PVLDB 1(1), 2008, pp. 647–659}
 * @see {@link https://doi.org/10.14778/1453856.1453965 Weiss, Karras & Bernstein, "Hexastore: Sextuple Indexing for Semantic Web Data Management," PVLDB 1(1), 2008, pp. 1008–1019}
 * @see {@link https://doi.org/10.1145/582095.582099 Selinger et al., "Access Path Selection in a Relational Database Management System," SIGMOD '79, pp. 23–34}
 */
export class MemoryStore implements RdfStore<RdfQuad> {
  /** kind marks this store as the built-in in-memory store (see StoreKind). */
  public readonly kind = "memory" as const;

  private quads: Map<string, RdfQuad> = new Map();
  private bySubject: Map<string, RdfQuad[]> = new Map();
  private byPredicate: Map<string, RdfQuad[]> = new Map();
  private byObject: Map<string, RdfQuad[]> = new Map();
  private byGraph: Map<string, RdfQuad[]> = new Map();
  private _version = 0;

  /**
   * version increments on every mutation, letting caches that snapshot the
   * store (the EXISTS synchronous index) detect staleness and rebuild only
   * when the data actually changed.
   */
  public get version(): number {
    return this._version;
  }

  public constructor(initialQuads?: RdfQuad[]) {
    if (initialQuads) {
      for (const q of initialQuads) {
        this.addQuad(q);
      }
    }
  }

  public addQuad(quad: RdfQuad): this;
  public addQuad(
    subject: RdfTerm,
    predicate: RdfTerm,
    object: RdfTerm,
    graph?: RdfTerm,
  ): this;
  public addQuad(
    quadOrSubject: RdfQuad | RdfTerm,
    predicate?: RdfTerm,
    object?: RdfTerm,
    graph?: RdfTerm,
  ): this {
    const quad =
      predicate !== undefined && object !== undefined
        ? DataFactory.quad(quadOrSubject as RdfTerm, predicate, object, graph)
        : (quadOrSubject as RdfQuad);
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
    this._version++;
    return this;
  }

  public removeQuad(quad: RdfQuad): this {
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
    this._version++;
    return this;
  }

  public remove(stream: RdfStream<RdfQuad>): RdfStream<RdfQuad> {
    subscribeQuadData(stream, (quad) => this.removeQuad(quad));
    return stream;
  }

  public import(stream: RdfStream<RdfQuad>): RdfStream<RdfQuad> {
    subscribeQuadData(stream, (quad) => this.addQuad(quad));
    return stream;
  }

  public getQuads(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): RdfQuad[] {
    const bucket = this.smallestBucket(subject, predicate, object, graph);
    if (bucket === null) {
      // No constraints: every quad matches, in insertion order.
      return [...this.quads.values()];
    }
    return bucket.filter(
      (quad) =>
        (subject == null || sameRdfTerm(quad.subject, subject)) &&
        (predicate == null || sameRdfTerm(quad.predicate, predicate)) &&
        (object == null || sameRdfTerm(quad.object, object)) &&
        (graph == null || sameRdfTerm(quad.graph, graph)),
    );
  }

  /** scanSize returns how many quads getQuads reads to answer a pattern. */
  public scanSize(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): number {
    const bucket = this.smallestBucket(subject, predicate, object, graph);
    return bucket === null ? this.quads.size : bucket.length;
  }

  /**
   * smallestBucket returns the fewest indexed quads that hold every match, or
   * null when no position is constrained.
   */
  private smallestBucket(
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

  public countQuads(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): number {
    return this.getQuads(subject, predicate, object, graph).length;
  }

  public removeMatches(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): MemoryStream {
    const matches = this.getQuads(subject, predicate, object, graph);
    for (const q of matches) {
      this.removeQuad(q);
    }
    return new MemoryStream(matches);
  }

  public deleteGraph(graph: RdfQuadGraph | string): MemoryStream {
    const graphTerm =
      typeof graph === "string" ? DataFactory.namedNode(graph) : graph;
    return this.removeMatches(null, null, null, graphTerm);
  }

  public match(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): MemoryStream {
    return new MemoryStream(this.getQuads(subject, predicate, object, graph));
  }

  public get size(): number {
    return this.quads.size;
  }
}
