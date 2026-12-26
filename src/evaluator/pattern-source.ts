import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  matchTerms,
  type PatternConstants,
  type Position,
} from "@/evaluator/match-terms.ts";
import { patternConstant, scanEntry } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import {
  datasetStoreOf,
  matchQuads,
  resolveGraphScope,
  simplePredicate,
} from "@/quad-store.ts";
import {
  asGraphScopedStore,
  asMemoryStore,
  storeKindOf,
} from "@/store-kind.ts";
import { StreamScan } from "@/store/stream-scan.ts";
import { termKey } from "@/term/mod.ts";

/**
 * PatternSource reads the quads of all patterns with the same constants. It asks
 * for each term once by subject and once by object at most, and reads on where a
 * scan paused. So it never reads more than three times what the pattern has.
 */
export class PatternSource {
  /** whole has all quads of the pattern, or null while they are not all read. */
  public whole: RdfQuad[] | null = null;
  /** declines tells that the store would rather have the whole pattern read. */
  public declines = false;
  /** size is how many quads a MemoryStore reads for the pattern, or null. */
  public readonly size: number | null;

  private readonly constants: PatternConstants;
  private readonly scan: StreamScan;
  private readonly bySubject = new Map<string, RdfQuad[]>();
  private readonly byObject = new Map<string, RdfQuad[]>();
  private reading: Promise<void>[] = [];

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly pattern: Triple,
    private readonly limits?: ExecutionLimits,
  ) {
    this.constants = {
      subject: patternConstant(pattern.subject),
      predicate: patternConstant(simplePredicate(pattern.predicate)),
      object: patternConstant(pattern.object),
      graph: resolveGraphScope(store),
    };
    this.size = this.sizeOf(null, null);
    this.scan = new StreamScan(store, this.constants, limits);
  }

  /** read has the quads that a paused scan gave so far. */
  public get read(): RdfQuad[] {
    return this.scan.quads;
  }

  /** sizeOf is how many quads a MemoryStore reads for a term, or null. */
  public sizeOf(
    position: Position | null,
    term: RdfTerm | null,
  ): number | null {
    const dataset = datasetStoreOf(this.store);
    if (storeKindOf(dataset) !== "memory") {
      return null;
    }
    const { subject, predicate, object, graph } = this.constants;
    return asMemoryStore(dataset).scanSize(
      position === "subject" ? term : subject,
      predicate,
      position === "object" ? term : object,
      graph,
    );
  }

  /** readTo reads the pattern up to `most` quads. A MemoryStore gives them all. */
  public async readTo(most: number): Promise<void> {
    if (this.size !== null) {
      const entry = await scanEntry(this.store, this.pattern, this.limits);
      this.whole = entry.candidates;
      return;
    }
    await this.scan.readTo(most);
    if (this.scan.done && this.whole === null) {
      const { quads } = this.scan;
      this.whole = quads;
      if (storeKindOf(this.store) === "graph-scoped") {
        const { subject, predicate, object, graph } = this.constants;
        const isAll = subject === null && predicate === null && object === null;
        asGraphScopedStore(this.store).noteScan(graph, quads.length, isAll);
      }
    }
  }

  /** close stops a scan that was not read to its end. */
  public close(): void {
    this.scan.close();
  }

  /** missing are the terms that were not looked up yet. */
  public missing(position: Position, terms: RdfTerm[]): RdfTerm[] {
    const found = this.foundBy(position);
    return terms.filter((term) => !found.has(termKey(term)));
  }

  /** lookUp gives the quads that have one of the terms, or null if it declines. */
  public async lookUp(
    position: Position,
    terms: RdfTerm[],
  ): Promise<RdfQuad[] | null> {
    const found = this.foundBy(position);
    const missing = this.missing(position, terms);
    if (missing.length > 0) {
      for (const term of missing) found.set(termKey(term), []);
      this.reading.push(this.fetch(position, missing, found));
    }
    // Another pattern may be reading some of the terms now.
    await Promise.all(this.reading);
    this.reading = [];
    if (this.declines) {
      return null;
    }
    // Patterns that need the same single term share its array, and its index.
    return terms.length === 1
      ? found.get(termKey(terms[0]))!
      : terms.flatMap((term) => found.get(termKey(term))!);
  }

  private foundBy(position: Position): Map<string, RdfQuad[]> {
    return position === "subject" ? this.bySubject : this.byObject;
  }

  private async fetch(
    position: Position,
    terms: RdfTerm[],
    found: Map<string, RdfQuad[]>,
  ): Promise<void> {
    const { store, constants, limits } = this;
    if (this.size === null) {
      const quads = await matchTerms(store, constants, position, terms, limits);
      this.declines = quads === null;
      // The store may add quads of terms that another lookup is reading.
      const asked = new Set(terms.map(termKey));
      for (const quad of quads ?? []) {
        const term = position === "subject" ? quad.subject : quad.object;
        if (asked.has(termKey(term))) found.get(termKey(term))!.push(quad);
      }
      return;
    }
    const { subject, predicate, object } = constants;
    for (const term of terms) {
      const quads = await matchQuads(
        store,
        position === "subject" ? term : subject,
        predicate,
        position === "object" ? term : object,
        null,
        limits,
      );
      found.set(termKey(term), quads);
    }
  }
}
