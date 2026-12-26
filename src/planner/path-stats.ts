import type { PathEntry, PathPair } from "@/evaluator/path-types.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import type { Term } from "@/parser/ast.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";
import { sameRdfTerm, sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";

/**
 * pathStats counts the pairs of a property path that can join, and the values at
 * its ends. The scan starts from one end and doesn't check the other, so
 * `:a :knows+ :b` has a pair for everything that `:a` reaches.
 */
export function pathStats(entry: PathEntry): PatternStats {
  const { subject, object } = entry;
  const isLoop =
    isQueryVar(subject) &&
    isQueryVar(object) &&
    getQueryVarName(subject) === getQueryVarName(object);
  const pairs = entry.pairs.filter(
    (pair) =>
      canBe(subject, pair.subject) &&
      canBe(object, pair.object) &&
      (!isLoop || sameRdfTerm(pair.subject, pair.object)),
  );
  const distinctByVar: PatternStats["distinctByVar"] = {};
  if (isQueryVar(subject)) {
    distinctByVar[getQueryVarName(subject)] = distinct(pairs, "subject");
  }
  if (isQueryVar(object)) {
    distinctByVar[getQueryVarName(object)] = distinct(pairs, "object");
  }
  return { candidates: pairs.length, distinctByVar };
}

function canBe(end: Term, value: RdfTerm): boolean {
  return isQueryVar(end) || sameRdfTerm(sparqlTermToRdfTerm(end), value);
}

function distinct(pairs: PathPair[], end: "subject" | "object"): number {
  const values = new Set<string>();
  for (const pair of pairs) {
    values.add(termKey(end === "subject" ? pair.subject : pair.object));
  }
  return values.size;
}
