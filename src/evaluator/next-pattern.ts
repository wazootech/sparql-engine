import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import {
  type Lookup,
  lookupCost,
  lookupFor,
  mostTerms,
} from "@/evaluator/look-up-pattern.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import { fallbackStats } from "@/planner/fallback-stats.ts";
import { scanEntryJoinCost } from "@/planner/join-cost-estimator.ts";
import { simplePredicate } from "@/quad-store.ts";

/**
 * MOST_GROWTH is how many times as many solutions a join may give, once they are
 * more than the quads of a long pattern. A join that gives more waits until all
 * patterns are read, as another order may avoid it.
 */
const MOST_GROWTH = 2;

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** NextPattern is the pattern to join, or to read if it has no entry yet. */
export interface NextPattern {
  start: PatternStart;
  lookup: Lookup | null;
}

/**
 * nextPattern picks what to do next with a block: join a pattern that was read, or
 * read one that was not, with the terms to look up if something narrows it.
 */
export function nextPattern(
  remaining: PatternStart[],
  bound: Set<string>,
  result: TermBinding[],
  long: number,
  limits?: ExecutionLimits,
): NextPattern {
  const joins = (start: PatternStart): boolean =>
    bound.size === 0 || variablesOf(start).some((name) => bound.has(name));
  const rowsAfter = (start: PatternStart): number => {
    limits?.countWork(result.length);
    // With every variable known, a pattern only filters.
    return variablesOf(start).every((name) => bound.has(name))
      ? result.length
      : scanEntryJoinCost(start.entry!, result, fallbackStats(start.entry!));
  };
  const read = remaining.filter((start) => start.entry !== null);
  const unread = remaining.filter((start) => start.entry === null);
  const near = read.filter(joins);
  const reachable = unread.filter(joins);
  if (near.length > 0 || (reachable.length === 0 && read.length > 0)) {
    const start = lowest(near.length > 0 ? near : read, rowsAfter);
    const rows = rowsAfter(start);
    const growth = Math.max(long, MOST_GROWTH * result.length);
    // In memory, more solutions than terms to look up seldom save a read.
    const useful = unread.some(
      ({ size }) => size === null || rows <= mostTerms(size),
    );
    if (useful && (bound.size === 0 || rows <= growth)) {
      return { start, lookup: null };
    }
  }
  const lookups = reachable.flatMap((start): NextPattern[] => {
    const lookup = lookupFor(start, result, limits);
    return lookup === null ? [] : [{ start, lookup }];
  });
  if (lookups.length > 0) {
    return lowest(lookups, ({ lookup }) => lookupCost(lookup!));
  }
  const pool = reachable.length > 0 ? reachable : unread;
  return { start: lowest(pool, scanCost), lookup: null };
}

/** lowest returns the item with the lowest cost, the first of equal ones. */
function lowest<Item>(items: Item[], cost: (item: Item) => number): Item {
  let best = items[0];
  let bestCost = cost(best);
  for (const item of items.slice(1)) {
    const itemCost = cost(item);
    if (itemCost < bestCost) {
      best = item;
      bestCost = itemCost;
    }
  }
  return best;
}

/**
 * scanCost ranks patterns to read in full: by size if it is known, and otherwise
 * by how much their constants narrow them. An object narrows more than a
 * predicate, but a class often has a large part of all subjects.
 */
function scanCost({ size, pattern }: PatternStart): number {
  if (size !== null) {
    return size;
  }
  const predicate = simplePredicate(pattern.predicate);
  const open = [
    isQueryVar(pattern.subject) ? 8 : 0,
    isQueryVar(pattern.object) ? 4 : 0,
    predicate.value === RDF_TYPE ? 2 : 0,
    isQueryVar(predicate) ? 1 : 0,
  ];
  return open.reduce((sum, part) => sum + part, 0);
}

/** variablesOf lists the variables that joining a pattern binds. */
export function variablesOf({ entry, pattern }: PatternStart): string[] {
  const subject = entry === null ? pattern.subject : entry.subject;
  const object = entry === null ? pattern.object : entry.object;
  const names: string[] = [];
  const add = (term: ScanEntry["subject"]): void => {
    if (isQueryVar(term)) {
      names.push(getQueryVarName(term));
    } else if (term.termType === "Quad") {
      [term.subject, term.predicate, term.object].forEach(add);
    }
  };
  [subject, simplePredicate(pattern.predicate), object].forEach(add);
  return names;
}
