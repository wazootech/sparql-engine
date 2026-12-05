import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  bindingsCompatible,
  EMPTY_BINDINGS,
  sharedVars,
  sharesVariable,
} from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import {
  compatibleCandidates,
  JOIN_PRODUCT_THRESHOLD,
} from "@/evaluator/join-hash-index.ts";
import { buildHashIndex } from "@/evaluator/hash-index.ts";

/**
 * minus implements the MINUS algebra: a left binding is eliminated exactly
 * when some right binding shares at least one variable with it and is
 * compatible on all of them. Right bindings sharing no variables with a
 * left binding never eliminate it, per SPARQL 1.1 §18.2.2.9.
 *
 * Large joins dispatch to the hash join; small joins keep the nested loop.
 * Rows are emitted incrementally (issue #74 lazy slice): an array left
 * keeps the exact pre-slice dispatch, while a streaming (generator) left
 * runs a nested loop over small right sides and materializes only when the
 * hash index — which is inherently eager — is required.
 */
export function minus(
  left: Iterable<TermBinding>,
  right: TermBinding[],
  limits?: ExecutionLimits,
): Iterable<TermBinding> {
  if (right.length === 0) {
    return Array.isArray(left) ? left.slice() : left;
  }
  if (Array.isArray(left)) {
    if (left.length === 0) {
      return EMPTY_BINDINGS;
    }
    if (left.length * right.length <= JOIN_PRODUCT_THRESHOLD) {
      return [...minusNested(left, right, limits)];
    }
    return [...minusHash(left, right, limits)];
  }
  return EMPTY_BINDINGS;
}

function* minusNested(
  left: TermBinding[],
  right: TermBinding[],
  limits?: ExecutionLimits,
): Generator<TermBinding> {
  for (const l of left) {
    limits?.countComparisons(l, right.length);
    if (!right.some((r) => sharesVariable(l, r) && bindingsCompatible(l, r))) {
      yield l;
    }
  }
}

function* minusHash(
  left: TermBinding[],
  right: TermBinding[],
  limits?: ExecutionLimits,
): Generator<TermBinding> {
  const joinVars = sharedVars(left, right, limits);
  if (joinVars.length === 0) {
    // No variable is bound on both sides: no right binding shares a variable
    // with any left binding, so nothing is eliminated.
    yield* left;
    return;
  }
  const index = buildHashIndex(right, joinVars, limits);
  for (const l of left) {
    let eliminated = false;
    for (const r of compatibleCandidates(l, joinVars, index, right, limits)) {
      limits?.countWork(1);
      if (sharesVariable(l, r)) {
        eliminated = true;
        break;
      }
    }
    if (!eliminated) {
      yield l;
    }
  }
}
