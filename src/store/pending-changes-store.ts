import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { KEY_WORK, SCAN_WORK } from "@/evaluator/term-size.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-match.ts";
import { anyQuadViaStream } from "@/quad-store-stream.ts";
import { asMemoryStore, storeKindOf } from "@/store-kind.ts";
import { deferredQuadStream } from "@/store/deferred-quad-stream.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { askReadsNarrowly, hasReadsNarrowly } from "@/store/reads-narrowly.ts";
import type { ReadsNarrowlyHook } from "@/store/reads-narrowly-hook.ts";
import { termKey } from "@/term/mod.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/**
 * PendingChangesStore is a read-only view of a store with the changes of an
 * uncommitted transaction applied. A transaction only buffers its writes, so
 * the store alone does not show an update operation what the operations before
 * it did, which SPARQL 1.1 Update requires (section 3: operations run in
 * order, each on the result of the last). Nothing here reaches the store.
 */
export class PendingChangesStore implements RdfSource<RdfQuad> {
  /** kind marks this store as a view of pending changes (see StoreKind). */
  public readonly kind = "pending-changes" as const;

  /**
   * readsNarrowly passes on the answer of the store, since every scan here is
   * one of the store. It stays unset for a store without the method.
   */
  public readonly readsNarrowly?: ReadsNarrowlyHook["readsNarrowly"];

  /** added holds the quads whose last change was an insert. */
  private readonly added = new MemoryStore();

  /** changed holds the key of every quad that was inserted or deleted. */
  private readonly changed = new Set<string>();

  /**
   * emptied holds the graphs without a stored quad left. They stay so, because
   * `changed` only grows; a later insert is in `added`.
   */
  private readonly emptied = new Set<string>();

  /**
   * witnesses holds, for a graph, the key of a stored quad that was not changed
   * when it was read. The graph exists until `changed` has that key.
   */
  private readonly witnesses = new Map<string, string>();

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly limits?: ExecutionLimits,
  ) {
    if (hasReadsNarrowly(store)) {
      this.readsNarrowly = () => askReadsNarrowly(store);
    }
  }

  /** add records an insert; a later delete of the same quad undoes it. */
  public add(item: RdfQuad): void {
    this.changed.add(quadDedupKey(item));
    this.added.addQuad(item);
  }

  /** delete records a delete; a later insert of the same quad undoes it. */
  public delete(item: RdfQuad): void {
    this.changed.add(quadDedupKey(item));
    // A MemoryStore looks for the quad among those that share a term with it.
    this.limits?.countWork(this.added.size / 8);
    this.added.removeQuad(item);
  }

  public match(
    subject: RdfTerm | null = null,
    predicate: RdfTerm | null = null,
    object: RdfTerm | null = null,
    graph: RdfTerm | null = null,
  ): RdfStream<RdfQuad> {
    return deferredQuadStream(
      this.currentQuads(subject, predicate, object, graph),
    );
  }

  /**
   * holdsQuad reports whether a graph has any quad after the changes. It reads
   * the store only if neither an insert nor an earlier read answers, and stops
   * at the first quad kept.
   */
  public async holdsQuad(graph: RdfTerm): Promise<boolean> {
    this.limits?.countWork(SCAN_WORK);
    if (this.added.scanSize(null, null, null, graph) > 0) {
      return true;
    }
    const key = termKey(graph);
    if (this.emptied.has(key)) {
      return false;
    }
    const witness = this.witnesses.get(key);
    if (witness !== undefined && !this.changed.has(witness)) {
      return true;
    }
    const kept = await this.keepsStoredQuad(graph, key);
    if (!kept) {
      this.emptied.add(key);
    }
    return kept;
  }

  private keepsStoredQuad(
    graph: RdfTerm,
    graphKey: string,
  ): boolean | Promise<boolean> {
    const kept = (item: RdfQuad): boolean => {
      this.limits?.countWork(KEY_WORK + this.limits.quadSize(item) / 16);
      const key = quadDedupKey(item);
      if (this.changed.has(key)) {
        return false;
      }
      this.witnesses.set(graphKey, key);
      return true;
    };
    if (storeKindOf(this.store) !== "memory") {
      return anyQuadViaStream(this.store, graph, kept, this.limits);
    }
    const stored = asMemoryStore(this.store);
    // Every stored quad that is gone has its key in `changed`.
    return (
      stored.scanSize(null, null, null, graph) > this.changed.size ||
      stored.someInGraph(graph, kept)
    );
  }

  // The store answers for the quads no operation touched, `added` for the rest.
  private async currentQuads(
    subject: RdfTerm | null,
    predicate: RdfTerm | null,
    object: RdfTerm | null,
    graph: RdfTerm | null,
  ): Promise<RdfQuad[]> {
    const stored = await matchQuads(
      this.store,
      subject,
      predicate,
      object,
      graph,
      this.limits,
    );
    if (this.changed.size === 0) {
      return stored;
    }
    const untouched = stored.filter((item) => {
      this.limits?.countWork(2 * KEY_WORK + this.limits.quadSize(item) / 16);
      return !this.changed.has(quadDedupKey(item));
    });
    const added = this.added.getQuads(subject, predicate, object, graph);
    return untouched.concat(added);
  }
}
