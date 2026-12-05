import type { RdfQuad, RdfStore } from "@/parser/rdf-terms.ts";
import type { MemoryStore } from "@/store/memory-store.ts";
import { asMemoryStore, storeKindOf } from "@/store-kind.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/** Change is what an update does to one quad in the end. */
interface Change {
  item: RdfQuad;
  added: boolean;
  /** removed tells that an insert came after a delete of the same quad. */
  removed: boolean;
}

/**
 * MemoryTransaction holds the changes of an update and writes them to a
 * MemoryStore in one synchronous step. An update that stops before then leaves
 * the store as it was. It holds one change for each quad.
 */
export class MemoryTransaction {
  private readonly changes = new Map<string, Change>();

  public constructor(private readonly store: MemoryStore) {}

  public add(item: RdfQuad): void {
    const key = quadDedupKey(item);
    const earlier = this.changes.get(key);
    if (earlier?.added === true) {
      return;
    }
    // A quad deleted before goes to the end, where the store would put it.
    this.changes.delete(key);
    this.changes.set(key, {
      item,
      added: true,
      removed: earlier !== undefined,
    });
  }

  public delete(item: RdfQuad): void {
    const key = quadDedupKey(item);
    if (this.changes.get(key)?.added !== false) {
      this.changes.set(key, { item, added: false, removed: true });
    }
  }

  public commit(): void {
    for (const change of this.changes.values()) {
      if (change.removed) {
        this.store.removeQuad(change.item);
      }
      if (change.added) {
        this.store.addQuad(change.item);
      }
    }
    this.changes.clear();
  }
}

/**
 * writableMemoryStore returns a store that updates can write to without a
 * createTransaction option, and throws for any other.
 */
export function writableMemoryStore(store: RdfStore): MemoryStore {
  if (storeKindOf(store) !== "memory") {
    throw new Error(
      "This store does not support SPARQL updates: pass a MemoryStore, " +
        "or provide createTransaction",
    );
  }
  const memory = asMemoryStore(store);
  if (
    typeof memory.addQuad !== "function" ||
    typeof memory.removeQuad !== "function"
  ) {
    throw new Error(
      "This store does not support SPARQL updates: pass a store with " +
        "addQuad/removeQuad or provide createTransaction",
    );
  }
  return memory;
}
