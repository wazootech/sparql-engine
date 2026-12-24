import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { copyBoundTerm } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { Pattern } from "@/parser/ast.ts";

/**
 * assigningScope is the scope of a group in which a BIND may set a variable of
 * the outer solution: a side of OPTIONAL, MINUS or UNION, or a subquery. The
 * group starts without the outer term, which only expressions of BIND can read.
 * Its rows are compared with that term when they are joined, because the rows
 * they join hold the outer solution.
 */
export function assigningScope(
  patterns: Pattern[],
  scope: ExistsScope,
): ExistsScope {
  const assigned = new Set<string>();
  addAssigned(patterns, assigned);
  const solution: TermBinding = {};
  const replaced: TermBinding = {};
  for (const name of Object.keys(scope.solution)) {
    copyBoundTerm(
      scope.solution,
      assigned.has(name) ? replaced : solution,
      name,
    );
  }
  return Object.keys(replaced).length === 0
    ? scope
    : { ...scope, solution, replaced: { ...scope.replaced, ...replaced } };
}

/**
 * addAssigned collects the variables that a BIND sets for the rows of a group.
 * Those of a subquery or a MINUS do not leave it. An OPTIONAL compares its own
 * with the outer terms, which the rest of the group sees.
 */
function addAssigned(patterns: Pattern[], names: Set<string>): void {
  for (const pattern of patterns) {
    if (pattern.type === "bind") {
      names.add(pattern.variable.value);
    } else if (
      pattern.type === "group" ||
      pattern.type === "graph" ||
      pattern.type === "union"
    ) {
      addAssigned(pattern.patterns, names);
    }
  }
}
