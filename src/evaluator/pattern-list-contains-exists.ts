import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import { pipelineNeedsExistsIndex } from "@/evaluator/select-having.ts";

/**
 * patternListContainsExists reports whether any pattern in the list (recursing
 * into OPTIONAL / MINUS / UNION / GRAPH / group bodies) contains an EXISTS or
 * NOT EXISTS expression. It drives prepareExistsIndex so the synchronous
 * EXISTS index is built exactly when a query needs it. A subquery in GRAPH ?g
 * runs only if there is a named graph, so `mayNotRun` leaves out an EXISTS in
 * its projection, GROUP BY, HAVING or ORDER BY: evaluateGraph prepares for that
 * one once it has found the graphs.
 */
export function patternListContainsExists(
  patterns: Pattern[] | undefined,
  mayNotRun = false,
): boolean {
  return (
    patterns?.some((pattern) => patternContainsExists(pattern, mayNotRun)) ??
    false
  );
}

function patternContainsExists(pattern: Pattern, mayNotRun: boolean): boolean {
  switch (pattern.type) {
    case "bgp":
    case "values":
      return false;
    case "filter":
    case "bind":
      return expressionContainsExists(pattern.expression);
    case "optional":
    case "minus":
    case "union":
    case "graph":
    case "group": {
      // (The previous ternary here was mangled by precedence into `always []`,
      // silently missing EXISTS inside OPTIONAL/MINUS/UNION/GRAPH/group
      // bodies — the OPTIONAL-hoisted-filter path had to re-prepare the
      // index itself. GRAPH's shorthand form carries plain triples, which
      // cannot contain EXISTS, so only `patterns` is checked.)
      return patternListContainsExists(
        (pattern as { patterns?: Pattern[] }).patterns,
        mayNotRun ||
          (pattern.type === "graph" && pattern.name.termType === "Variable"),
      );
    }
    case "query": {
      const query = pattern as unknown as SelectQuery;
      return (
        patternListContainsExists(query.where, mayNotRun) ||
        (!mayNotRun && pipelineNeedsExistsIndex(query))
      );
    }
    default:
      return false;
  }
}
