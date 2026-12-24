import type {
  RdfQuad,
  RdfQuadGraph,
  RdfStore,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { MemoryStream, subscribeQuadData } from "@/store/quad-stream.ts";
import { sameRdfTerm } from "@/term/mod.ts";
import { DataFactory } from "@/term/data-factory.ts";

import { QuadIndex } from "@/store/quad-index.ts";
export { MemoryStream };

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

  private readonly index = new QuadIndex();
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
    this.index.add(quad);
    this._version++;
    return this;
  }

  public removeQuad(quad: RdfQuad): this {
    this.index.remove(quad);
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
    const bucket = this.index.smallestBucket(subject, predicate, object, graph);
    if (bucket === null) {
      // No constraints: every quad matches, in insertion order.
      return this.index.values();
    }
    return bucket.filter(
      (quad) =>
        (subject == null || sameRdfTerm(quad.subject, subject)) &&
        (predicate == null || sameRdfTerm(quad.predicate, predicate)) &&
        (object == null || sameRdfTerm(quad.object, object)) &&
        (graph == null || sameRdfTerm(quad.graph, graph)),
    );
  }

  /** someInGraph reports whether `accept` takes a quad, and stops at that one. */
  public someInGraph(
    graph: RdfTerm,
    accept: (quad: RdfQuad) => boolean,
  ): boolean {
    const bucket = this.index.smallestBucket(null, null, null, graph) ?? [];
    return bucket.some(accept);
  }

  /** scanSize returns how many quads getQuads reads to answer a pattern. */
  public scanSize(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): number {
    const bucket = this.index.smallestBucket(subject, predicate, object, graph);
    return bucket === null ? this.index.size : bucket.length;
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
    return this.index.size;
  }
}
