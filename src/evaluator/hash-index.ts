import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { joinKey, readBoundTerm } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { termKey } from "@/term/mod.ts";

/**
 * HashIndex is the right side indexed for probing:
 * - exact buckets total bindings (those binding every shared variable) by
 *   their full key, so identical keys are compatible by construction;
 * - byVar buckets every binding by each shared variable it binds, for
 *   partial left bindings to probe their most selective variable; it is built
 *   when the first of them comes;
 * - partials holds the right bindings missing at least one shared variable
 *   (OPTIONAL failures), which are wildcards and need per-probe checks.
 */
export interface HashIndex {
  exact: Map<string, TermBinding[]>;
  byVar: Map<string, Map<string, TermBinding[]>> | null;
  partials: TermBinding[];
}

export function buildHashIndex(
  right: TermBinding[],
  joinVars: string[],
  limits?: ExecutionLimits,
): HashIndex {
  const exact = new Map<string, TermBinding[]>();
  const partials: TermBinding[] = [];
  limits?.countBytes(16 * right.length);
  for (const binding of right) {
    if (!bindsAll(binding, joinVars)) {
      partials.push(binding);
      continue;
    }
    const size = keySize(binding, joinVars, limits);
    limits?.countKey(size);
    const key = joinKey(binding, joinVars);
    if (!addToBucket(exact, key, binding)) {
      limits?.dropKey(size);
    }
  }
  return { exact, byVar: null, partials };
}

/** indexByVariable buckets bindings by each shared variable they bind. */
export function indexByVariable(
  right: TermBinding[],
  joinVars: string[],
  limits?: ExecutionLimits,
): Map<string, Map<string, TermBinding[]>> {
  const byVar = new Map<string, Map<string, TermBinding[]>>();
  for (const name of joinVars) {
    const buckets = new Map<string, TermBinding[]>();
    limits?.countBytes(16 * right.length);
    for (const binding of right) {
      const term = readBoundTerm(binding, name);
      if (term === undefined) {
        continue;
      }
      const size = limits?.termSize(term) ?? 0;
      limits?.countKey(size);
      if (!addToBucket(buckets, termKey(term), binding)) {
        limits?.dropKey(size);
      }
    }
    byVar.set(name, buckets);
  }
  return byVar;
}

/** addToBucket adds a binding under a key, and tells whether the key is new. */
function addToBucket(
  buckets: Map<string, TermBinding[]>,
  key: string,
  binding: TermBinding,
): boolean {
  const bucket = buckets.get(key);
  if (bucket) {
    bucket.push(binding);
    return false;
  }
  buckets.set(key, [binding]);
  return true;
}

/** keySize returns the size of the terms that joinKey reads. */
export function keySize(
  binding: TermBinding,
  names: string[],
  limits?: ExecutionLimits,
): number {
  let size = 0;
  if (limits?.measures === true) {
    for (const name of names) {
      size += limits.termSize(readBoundTerm(binding, name) ?? null);
    }
  }
  return size;
}

/** bindsAll tells whether a binding has a term for every variable. */
export function bindsAll(binding: TermBinding, names: string[]): boolean {
  for (const name of names) {
    const term = readBoundTerm(binding, name);
    if (term === undefined) {
      return false;
    }
  }
  return true;
}
