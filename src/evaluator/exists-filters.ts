import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { Expression } from "@/parser/ast.ts";
import { addUngrouped, childExpressions } from "@/parser/sparql-scope.ts";

/** ONCE_PER_ROW are the functions that give another value on every call. */
const ONCE_PER_ROW = new Set(["bnode", "rand", "struuid", "uuid"]);

/**
 * filterIsReady reports whether a FILTER can run on these rows before the rest
 * of its group. Its result is then final: later patterns only add variables to a
 * row, repeat it or drop it. So every variable that the FILTER names must be
 * bound, also in BOUND, COALESCE and IF. An EXISTS waits, as it sees them all.
 */
export function filterIsReady(
  expression: Expression,
  rows: TermBinding[],
  limits: ExecutionLimits | undefined,
): boolean {
  if (expressionContainsExists(expression) || changesPerRow(expression)) {
    return false;
  }
  const names = new Set<string>();
  addUngrouped(expression, names);
  for (const row of rows) {
    limits?.countWork(1);
    for (const name of names) {
      if (row[name] === undefined) {
        return false;
      }
    }
  }
  return true;
}

function changesPerRow(expression: Expression): boolean {
  if ("termType" in expression) {
    return false;
  }
  return (
    (expression.type === "operation" &&
      ONCE_PER_ROW.has(expression.operator.toLowerCase())) ||
    childExpressions(expression).some(changesPerRow)
  );
}
