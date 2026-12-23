import type { Pattern } from "@/parser/sparql-parser.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";

/**
 * patternListContainsExists reports whether any pattern in the list (recursing
 * into OPTIONAL / MINUS / UNION / GRAPH / group bodies) contains an EXISTS or
 * NOT EXISTS expression. It drives prepareExistsIndex so the synchronous
 * EXISTS index is built exactly when a query needs it.
 */
export function patternListContainsExists(
  patterns: Pattern[] | undefined,
): boolean {
  return patterns?.some(patternContainsExists) ?? false;
}

function patternContainsExists(pattern: Pattern): boolean {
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
      );
    }
    case "query":
      return patternListContainsExists(
        (pattern as unknown as { where: Pattern[] }).where ?? [],
      );
    default:
      return false;
  }
}
