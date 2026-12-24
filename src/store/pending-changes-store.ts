import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { KEY_WORK } from "@/evaluator/term-size.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-match.ts";
import { deferredQuadStream } from "@/store/deferred-quad-stream.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { askReadsNarrowly, hasReadsNarrowly } from "@/store/reads-narrowly.ts";
import type { ReadsNarrowlyHook } from "@/store/reads-narrowly-hook.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/**
 * PendingChangesStore is a read-only view of a store with the changes of an
 * uncommitted transaction applied. A transaction only buffers its writes, so
 * the store alone does not show an update operation what the operations before
 * it did, which SPARQL 1.1 Update requires (section 3: operations run in
 * order, each on the result of the last). Nothing here reaches the store.
 */
export class PendingChangesStore implements RdfSource<RdfQuad> {
  /**
   * readsNarrowly passes on the answer of the store, since every scan here is
   * one of the store. It stays unset for a store without the method.
   */
  public readonly readsNarrowly?: ReadsNarrowlyHook["readsNarrowly"];

  /** added holds the quads whose last change was an insert. */
  private readonly added = new MemoryStore();

  /** changed holds the key of every quad that was inserted or deleted. */
  private readonly changed = new Set<string>();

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
