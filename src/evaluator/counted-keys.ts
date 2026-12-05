import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { termKey } from "@/term/mod.ts";

/**
 * CountedKeys is a set of keys that counts towards the limits of a request. Each
 * key counts before it is built, and not at all when it was there already.
 */
export class CountedKeys {
  private readonly keys = new Set<string>();

  public constructor(private readonly limits?: ExecutionLimits) {}

  /** add keeps a key for terms of that size, and tells whether it is new. */
  public add(size: number, buildKey: () => string): boolean {
    this.limits?.countKey(size);
    const key = buildKey();
    if (this.keys.has(key)) {
      this.limits?.dropKey(size);
      return false;
    }
    this.keys.add(key);
    return true;
  }

  /** addTerm keeps the key of a term, and tells whether it is new. */
  public addTerm(term: RdfTerm): boolean {
    return this.add(this.limits?.termSize(term) ?? 0, () => termKey(term));
  }
}
