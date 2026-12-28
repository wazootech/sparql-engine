import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  hasConstants,
  type Lookup,
  type PatternConstants,
} from "@/evaluator/match-terms.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-store.ts";
import { StreamScan } from "@/store/stream-scan.ts";
import { termKey } from "@/term/mod.ts";

/** TermQuads are the quads of a term, once read, or null if the store declined. */
interface TermQuads {
  quads: RdfQuad[] | null;
  readonly read: Promise<void>;
}

/**
 * TermLookups reads the quads of a pattern that have known terms. It asks for each
 * term once by subject and once by object at most.
 */
export class TermLookups {
  /** declines tells that the store would rather have the whole pattern read. */
  public declines = false;

  /** scans are the reads that did not end yet. */
  private readonly scans: StreamScan[] = [];
  private readonly bySubject = new Map<string, TermQuads>();
  private readonly byObject = new Map<string, TermQuads>();

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly constants: PatternConstants,
    private readonly isMemory: boolean,
    private readonly page: number,
    private readonly limits?: ExecutionLimits,
  ) {}

  /** close stops the reads that did not end. */
  public close(): void {
    for (const scan of this.scans) scan.close();
  }

  /** missing are the terms that were not looked up yet. */
  public missing({ position, terms }: Lookup): RdfTerm[] {
    const found = position === "subject" ? this.bySubject : this.byObject;
    return terms.filter((term) => !found.has(termKey(term)));
  }

  /** lookUp gives the quads that have one of the terms, or null if it declines. */
  public async lookUp(
    lookup: Lookup,
    onPage: () => void,
  ): Promise<RdfQuad[] | null> {
    const { position, terms } = lookup;
    const found = position === "subject" ? this.bySubject : this.byObject;
    const missing = this.missing(lookup);
    if (missing.length > 0) {
      const read = this.isMemory
        ? this.fetchEach({ position, terms: missing }, found)
        : this.fetch({ position, terms: missing }, found, onPage);
      for (const term of missing) {
        found.set(termKey(term), { quads: [], read });
      }
    }
    // Another pattern may be reading some of the terms now.
    const asked = terms.map((term) => found.get(termKey(term))!);
    await Promise.all(asked.map(({ read }) => read));
    if (asked.some(({ quads }) => quads === null)) {
      return null;
    }
    // Patterns that need the same single term share its array, and its index.
    return asked.length === 1
      ? asked[0].quads
      : asked.flatMap(({ quads }) => quads!);
  }

  /** fetch reads terms from a store with matchAny(). */
  private async fetch(
    lookup: Lookup,
    found: Map<string, TermQuads>,
    onPage: () => void,
  ): Promise<void> {
    const { store, constants, page, limits } = this;
    const scan = new StreamScan(store, constants, lookup, page, limits);
    scan.onPage = onPage;
    this.scans.push(scan);
    await scan.readTo(Infinity);
    this.scans.splice(this.scans.indexOf(scan), 1);
    // The store may add quads, also of terms that another lookup is reading.
    const asked = new Set(lookup.terms.map(termKey));
    if (scan.declined) {
      this.declines = true;
      for (const key of asked) found.get(key)!.quads = null;
      return;
    }
    for (const quad of scan.quads) {
      const key = termKey(
        lookup.position === "subject" ? quad.subject : quad.object,
      );
      if (asked.has(key) && hasConstants(constants, quad)) {
        found.get(key)!.quads!.push(quad);
      }
    }
  }

  /** fetchEach reads each term from the indexes of a MemoryStore. */
  private async fetchEach(
    { position, terms }: Lookup,
    found: Map<string, TermQuads>,
  ): Promise<void> {
    const { subject, predicate, object } = this.constants;
    for (const term of terms) {
      const quads = await matchQuads(
        this.store,
        position === "subject" ? term : subject,
        predicate,
        position === "object" ? term : object,
        null,
        this.limits,
      );
      found.get(termKey(term))!.quads = quads;
    }
  }
}
