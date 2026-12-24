import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { buildHashIndex } from "@/evaluator/hash-index.ts";
import { innerJoin } from "@/evaluator/inner-join.ts";
import {
  compatibleCandidates,
  JOIN_PRODUCT_THRESHOLD,
} from "@/evaluator/join-hash-index.ts";
import { sharedVars } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { minus } from "@/evaluator/minus.ts";

/*
 * Joins of two sides that both hold the outer solution. They agree on it, so a
 * large join leaves those variables out of its hash keys.
 */

/** existsMinus is `minus` for two sides that both hold the outer solution. */
export function existsMinus(
  left: TermBinding[],
  right: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { limits, solution } = scope;
  if (isSmall(left, right) || Object.keys(solution).length === 0) {
    return minus(left, right, limits) as unknown as TermBinding[];
  }
  const names = ownNames(left, right, scope);
  if (names.length === 0) {
    return [];
  }
  const index = buildHashIndex(right, names, limits);
  return left.filter(
    (row) =>
      compatibleCandidates(row, names, index, right, limits).length === 0,
  );
}

/** existsJoin is `innerJoin` for two sides that both hold the outer solution. */
export function existsJoin(
  left: TermBinding[],
  right: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { limits } = scope;
  const names = isSmall(left, right) ? [] : ownNames(left, right, scope);
  if (names.length === 0) {
    return innerJoin(left, right, limits) as unknown as TermBinding[];
  }
  const index = buildHashIndex(right, names, limits);
  const joined: TermBinding[] = [];
  for (const row of left) {
    for (const other of compatibleCandidates(
      row,
      names,
      index,
      right,
      limits,
    )) {
      const merged = { ...row, ...other };
      limits?.countRow(merged);
      joined.push(merged);
    }
  }
  return joined;
}

function isSmall(left: TermBinding[], right: TermBinding[]): boolean {
  return left.length * right.length <= JOIN_PRODUCT_THRESHOLD;
}

/** ownNames returns the shared variables that are not of the outer solution. */
function ownNames(
  left: TermBinding[],
  right: TermBinding[],
  scope: ExistsScope,
): string[] {
  return sharedVars(left, right, scope.limits).filter(
    (name) => scope.solution[name] === undefined,
  );
}
