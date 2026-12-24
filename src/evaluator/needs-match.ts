import { matchesZeroSteps } from "@/evaluator/path-exists-scans.ts";
import { isPropertyPath } from "@/evaluator/path-types.ts";
import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";

/**
 * needsMatch reports whether a group has no solution in a graph unless one of
 * its triple patterns matches there. When it does not, as in `GRAPH ?g {}` or a
 * group of only OPTIONAL, which graphs exist decides the result, and the quads
 * its patterns match do not show that. It says false when unsure.
 */
export function needsMatch(patterns: Pattern[]): boolean {
  return patterns.some(patternNeedsMatch);
}

function patternNeedsMatch(pattern: Pattern): boolean {
  switch (pattern.type) {
    case "bgp":
      return pattern.triples.some(
        ({ predicate }) =>
          !isPropertyPath(predicate) || !matchesZeroSteps(predicate),
      );
    case "group":
      return needsMatch(pattern.patterns);
    case "union":
      return pattern.patterns.every(patternNeedsMatch);
    case "query": {
      // An aggregate without GROUP BY gives a row even for no solutions. It
      // can only be in an expression.
      const query = pattern as unknown as SelectQuery;
      return (
        query.having === undefined &&
        query.order === undefined &&
        query.variables.every((item) => !("expression" in item)) &&
        needsMatch(query.where ?? [])
      );
    }
    default:
      return false;
  }
}
