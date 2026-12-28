import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { PatternConstants, Position } from "@/evaluator/match-terms.ts";
import { patternConstant, scanEntry } from "@/evaluator/scan-entry.ts";
import { TermLookups } from "@/evaluator/term-lookups.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import {
  datasetStoreOf,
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

/** Hits counts the first quads of a scan that have one of the terms. */
interface Hits {
  readonly position: Position;
  readonly keys: Map<string, RdfTerm>;
  of: number;
  count: number;
}

/**
 * PatternSource reads the quads of all patterns with the same constants. It asks
 * for each term once by subject and once by object at most, and reads on where a
 * scan paused. So it never reads more than three times what the pattern has.
 */
export class PatternSource {
  /** whole has all quads of the pattern, or null while they are not all read. */
  public whole: RdfQuad[] | null = null;
  /** size is how many quads a MemoryStore reads for the pattern, or null. */
  public readonly size: number | null;

  /** lookups reads only the quads that have known terms. */
  public readonly lookups: TermLookups;

  private readonly constants: PatternConstants;
  private readonly scan: StreamScan;
  /**
   * hits remembers how many quads of the scan had known terms. Patterns that share
   * the scan can know different ones.
   */
  private readonly hits: Hits[] = [];

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly pattern: Triple,
    private readonly page: number,
    private readonly limits?: ExecutionLimits,
  ) {
    this.constants = {
      subject: patternConstant(pattern.subject),
      predicate: patternConstant(simplePredicate(pattern.predicate)),
      object: patternConstant(pattern.object),
      graph: resolveGraphScope(store),
    };
    this.size = this.sizeOf(null, null);
    this.scan = new StreamScan(store, this.constants, null, page, limits);
    this.lookups = new TermLookups(
      store,
      this.constants,
      this.size !== null,
      page,
      limits,
    );
  }

  /** read is how many quads a paused scan gave so far. */
  public get read(): number {
    return this.scan.quads.length;
  }

  /** hitsOf counts those that have one of the terms, by their keys. */
  public hitsOf(position: Position, keys: Map<string, RdfTerm>): number {
    const { quads } = this.scan;
    let hits = this.hits.find(
      (one) => one.position === position && one.keys === keys,
    );
    if (hits === undefined) {
      hits = { position, keys, of: 0, count: 0 };
      this.hits.push(hits);
    }
    for (; hits.of < quads.length; hits.of++) {
      const quad = quads[hits.of];
      const term = position === "subject" ? quad.subject : quad.object;
      if (keys.has(termKey(term))) hits.count++;
    }
    return hits.count;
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

  /** readPage reads one more page of the pattern. A MemoryStore gives it all. */
  public async readPage(): Promise<void> {
    if (this.size !== null) {
      const entry = await scanEntry(this.store, this.pattern, this.limits);
      this.whole = entry.candidates;
      return;
    }
    await this.scan.readTo(this.read + this.page);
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

  /** close stops the reads that did not end. */
  public close(): void {
    this.scan.close();
    this.lookups.close();
  }
}
