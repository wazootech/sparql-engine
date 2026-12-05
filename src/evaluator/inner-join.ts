import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  bindingsCompatible,
  EMPTY_BINDINGS,
  sharedVars,
} from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import {
  compatibleCandidates,
  JOIN_PRODUCT_THRESHOLD,
} from "@/evaluator/join-hash-index.ts";
import { buildHashIndex } from "@/evaluator/hash-index.ts";

/**
 * innerJoin merges two binding sets with a natural join: every compatible
 * pair of bindings (one from each side) combines into one result, preserving
 * multiset semantics. It threads a group element's independently evaluated
 * solutions (e.g. UNION branches) into the incoming solutions, matching the
 * Join(P, Union(Q1, Q2)) algebra translation.
 *
 * Large joins dispatch to the hash join; small joins keep the nested loop,
 * which is faster below the hash-setup overhead. Rows are emitted
 * incrementally (issue #74 lazy slice): an array left keeps the exact
 * pre-slice dispatch, while a streaming (generator) left runs a nested loop
 * over small right sides and materializes only when the hash index — which
 * is inherently eager — is required.
 */
export function innerJoin(
  left: Iterable<TermBinding>,
  right: TermBinding[],
  limits?: ExecutionLimits,
): Iterable<TermBinding> {
  if (right.length === 0) {
    return EMPTY_BINDINGS;
  }
  if (Array.isArray(left)) {
    if (left.length === 0) {
      return EMPTY_BINDINGS;
    }
    if (left.length * right.length <= JOIN_PRODUCT_THRESHOLD) {
      return [...innerJoinNested(left, right, limits)];
    }
    return [...innerJoinHash(left, right, limits)];
  }
  return EMPTY_BINDINGS;
}

function* innerJoinNested(
  left: TermBinding[],
  right: TermBinding[],
  limits?: ExecutionLimits,
): Generator<TermBinding> {
  for (const l of left) {
    limits?.countComparisons(l, right.length);
    for (const r of right) {
      if (bindingsCompatible(l, r)) {
        const merged = { ...l, ...r };
        limits?.countRow(merged);
        yield merged;
      }
    }
  }
}

function* innerJoinHash(
  left: TermBinding[],
  right: TermBinding[],
  limits?: ExecutionLimits,
): Generator<TermBinding> {
  const joinVars = sharedVars(left, right, limits);
  if (joinVars.length === 0) {
    for (const binding of innerJoinNested(left, right, limits)) {
      yield binding;
    }
    return;
  }
  const index = buildHashIndex(right, joinVars, limits);
  for (const l of left) {
    for (const r of compatibleCandidates(l, joinVars, index, right, limits)) {
      const merged = { ...l, ...r };
      limits?.countRow(merged);
      yield merged;
    }
  }
}
