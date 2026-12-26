import type { PathEntry } from "@/evaluator/path-types.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";
import { termKey } from "@/term/mod.ts";

/** pathStats counts the pairs of a property path, and the values at its ends. */
export function pathStats(entry: PathEntry): PatternStats {
  const { subject, object, pairs } = entry;
  const distinctByVar: PatternStats["distinctByVar"] = {};
  if (subject.termType === "Variable") {
    const values = new Set(pairs.map((pair) => termKey(pair.subject)));
    distinctByVar[subject.value] = values.size;
  }
  if (object.termType === "Variable") {
    const values = new Set(pairs.map((pair) => termKey(pair.object)));
    distinctByVar[object.value] = values.size;
  }
  return { candidates: pairs.length, distinctByVar };
}
