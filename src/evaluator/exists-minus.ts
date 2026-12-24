import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { buildHashIndex } from "@/evaluator/hash-index.ts";
import {
  compatibleCandidates,
  JOIN_PRODUCT_THRESHOLD,
} from "@/evaluator/join-hash-index.ts";
import { sharedVars } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { minus } from "@/evaluator/minus.ts";

/**
 * existsMinus is `minus` for two sides that both hold the outer solution. They
 * agree on it, so a large MINUS leaves those variables out of its hash keys.
 */
export function existsMinus(
  left: TermBinding[],
  right: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { limits, solution } = scope;
  if (
    left.length * right.length <= JOIN_PRODUCT_THRESHOLD ||
    Object.keys(solution).length === 0
  ) {
    return minus(left, right, limits) as unknown as TermBinding[];
  }
  const names = sharedVars(left, right, limits).filter(
    (name) => solution[name] === undefined,
  );
  if (names.length === 0) {
    return [];
  }
  const index = buildHashIndex(right, names, limits);
  return left.filter(
    (row) =>
      compatibleCandidates(row, names, index, right, limits).length === 0,
  );
}
