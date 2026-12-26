import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { patternVariables } from "@/evaluator/extended-binding.ts";
import { matchPatternTerm } from "@/evaluator/scan-entry.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { bucketsBy, type QuadIndex } from "@/quad-index.ts";
import { termKey } from "@/term/mod.ts";

/** ValueCounts says how many rows have each value of one variable. */
export interface ValueCounts {
  /** distinct is the number of different values. */
  distinct: number;
  /** keys lists the values by termKey. */
  keys(): Iterable<string>;
  /** count is the number of rows that join with a value. */
  count(key: string): number;
  /** partial tells that some rows have no value; those join with any. */
  partial: boolean;
}

/** JoinRelation is one side of a join: rows so far, or what a pattern matches. */
export interface JoinRelation {
  size: number;
  variables: Set<string>;
  countsOf(name: string, limits?: ExecutionLimits): ValueCounts;
}

/** rowsRelation describes solutions. */
export function rowsRelation(rows: TermBinding[]): JoinRelation {
  const variables = new Set<string>();
  for (const row of rows) {
    for (const name of Object.keys(row)) variables.add(name);
  }
  return {
    size: rows.length,
    variables,
    countsOf: (name, limits) => countRows(rows, name, limits),
  };
}

/** patternRelation describes the quads of a pattern, by the index that joins use. */
export function patternRelation(
  entry: ScanEntry,
  index: QuadIndex,
): JoinRelation {
  const { subject, predicate, object } = patternVariables(
    entry.subject,
    entry.predicate,
    entry.object,
  );
  const names = [subject, predicate, object].filter((name) => name !== "");
  const variables = new Set(names);
  // The scan doesn't look inside triple terms, or compare two positions.
  if (entry.object.termType === "Quad" || variables.size < names.length) {
    return rowsRelation(matchedRows(entry));
  }
  return {
    size: entry.candidates.length,
    variables,
    countsOf: (name, limits) => {
      const position =
        name === subject
          ? "subject"
          : name === predicate
            ? "predicate"
            : "object";
      return countBuckets(bucketsBy(index, position, limits));
    },
  };
}

function countBuckets(buckets: Map<string, RdfQuad[]>): ValueCounts {
  return {
    distinct: buckets.size,
    keys: () => buckets.keys(),
    count: (key) => buckets.get(key)?.length ?? 0,
    partial: false,
  };
}

function countRows(
  rows: TermBinding[],
  name: string,
  limits?: ExecutionLimits,
): ValueCounts {
  const counts = new Map<string, number>();
  let unbound = 0;
  for (const row of rows) {
    const value = row[name];
    limits?.countReading(value);
    if (value === undefined) {
      unbound++;
      continue;
    }
    const key = termKey(value);
    const count = counts.get(key);
    if (count === undefined) limits?.countKey(limits.termSize(value));
    counts.set(key, (count ?? 0) + 1);
  }
  return {
    distinct: counts.size,
    keys: () => counts.keys(),
    count: (key) => (counts.get(key) ?? 0) + unbound,
    partial: unbound > 0,
  };
}

/** matchedRows gives the rows of a pattern on its own. */
function matchedRows(entry: ScanEntry): TermBinding[] {
  const rows: TermBinding[] = [];
  for (const quad of entry.candidates) {
    let row = matchPatternTerm(entry.subject, quad.subject, {});
    if (row !== null)
      row = matchPatternTerm(entry.predicate, quad.predicate, row);
    if (row !== null) row = matchPatternTerm(entry.object, quad.object, row);
    if (row !== null) rows.push(row);
  }
  return rows;
}
