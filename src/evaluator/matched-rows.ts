import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { matchPatternTerm } from "@/evaluator/scan-entry.ts";

/** matchedRows gives the rows of a pattern on its own. */
export function matchedRows(
  entry: ScanEntry,
  limits?: ExecutionLimits,
): TermBinding[] {
  const rows: TermBinding[] = [];
  for (const quad of entry.candidates) {
    limits?.countWork(1);
    let row = matchPatternTerm(entry.subject, quad.subject, {});
    if (row !== null)
      row = matchPatternTerm(entry.predicate, quad.predicate, row);
    if (row !== null) row = matchPatternTerm(entry.object, quad.object, row);
    if (row !== null) rows.push(row);
  }
  return rows;
}
