import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { isPropertyPath } from "@/evaluator/path-types.ts";
import { resolveTerm } from "@/evaluator/scan-entry.ts";
import type { Pattern, Triple } from "@/parser/ast.ts";
import { addTermVariables } from "@/parser/sparql-scope.ts";
import { simplePredicate, smallestBucket } from "@/quad-store.ts";

/**
 * largestRead estimates the most quads that one triple pattern of some joins
 * reads when nothing but the outer solution narrows it. It counts the patterns
 * that use one of the names, as only their terms could make those read less.
 */
export function largestRead(
  joins: Pattern[],
  names: Set<string>,
  scope: ExistsScope,
): number {
  let largest = 0;
  for (const pattern of joins) {
    if (pattern.type === "bgp") {
      for (const triple of pattern.triples) {
        if (usesName(triple, names)) {
          largest = Math.max(largest, readSize(triple, scope));
        }
      }
    } else if (
      pattern.type === "group" ||
      pattern.type === "union" ||
      pattern.type === "graph"
    ) {
      largest = Math.max(largest, largestRead(pattern.patterns, names, scope));
    } else if (pattern.type === "query") {
      largest = scope.quads.length;
    }
  }
  return largest;
}

function usesName(triple: Triple, names: Set<string>): boolean {
  const used = new Set<string>();
  addTermVariables(triple.subject, used);
  if (!isPropertyPath(triple.predicate)) {
    addTermVariables(simplePredicate(triple.predicate), used);
  }
  addTermVariables(triple.object, used);
  for (const name of used) {
    if (names.has(name)) {
      return true;
    }
  }
  return false;
}

/** readSize counts quads of every graph, as the index that a join reads does. */
function readSize(triple: Triple, scope: ExistsScope): number {
  const { index, limits, quads, solution } = scope;
  if (isPropertyPath(triple.predicate) || triple.object.termType === "Quad") {
    return quads.length;
  }
  const bucket = smallestBucket(
    index,
    resolveTerm(triple.subject, solution),
    resolveTerm(simplePredicate(triple.predicate), solution),
    resolveTerm(triple.object, solution),
    limits,
  );
  const size = bucket?.length ?? quads.length;
  // Few quads match `?x :p ?x`, and one that gives no row costs little to read.
  const repeats =
    triple.subject.termType === "Variable" &&
    triple.object.termType === "Variable" &&
    triple.subject.value === triple.object.value;
  return repeats ? size / 4 : size;
}
