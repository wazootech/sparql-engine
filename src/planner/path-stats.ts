import { matchPair } from "@/evaluator/join-path-pattern.ts";
import type { PathEntry } from "@/evaluator/path-types.ts";
import { addVariables } from "@/planner/pattern-shape.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";
import { termKey } from "@/term/mod.ts";

/**
 * pathStats counts the pairs of a property path that can join, and the values of
 * its variables, with those inside a triple term. The scan starts from one end
 * and doesn't check the other, so `:a :knows+ :b` has a pair for everything that
 * `:a` reaches.
 */
export function pathStats(entry: PathEntry): PatternStats {
  const names = new Set<string>();
  addVariables(entry.subject, names);
  addVariables(entry.object, names);
  const values = new Map([...names].map((name) => [name, new Set<string>()]));
  let candidates = 0;
  for (const pair of entry.pairs) {
    const row = matchPair(entry, pair, {});
    if (row === null) continue;
    candidates++;
    for (const [name, seen] of values) seen.add(termKey(row[name]));
  }
  const distinctByVar: PatternStats["distinctByVar"] = {};
  for (const [name, seen] of values) {
    distinctByVar[name] = seen.size;
  }
  return { candidates, distinctByVar };
}
