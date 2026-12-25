import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { joinTriplePattern } from "@/evaluator/join-triple-pattern.ts";
import {
  type Lookup,
  lookupCost,
  lookupFor,
  lookUpPattern,
} from "@/evaluator/look-up-pattern.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import {
  getQueryVarName,
  isQueryVar,
  scanEntry,
} from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { fallbackStats } from "@/planner/fallback-stats.ts";
import { scanEntryJoinCost } from "@/planner/join-cost-estimator.ts";
import { boundVariables } from "@/planner/join-order-search.ts";
import { simplePredicate } from "@/quad-store.ts";

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/**
 * joinWithLookups joins a block that has long patterns. It joins the short ones
 * that share a variable first, then looks up only the quads of a long pattern
 * that the solutions so far can join, and reads a long pattern in full only when
 * nothing narrows it.
 *
 * Prior art: fetching the matches of one side for a batch of bindings of the
 * other is the bind join of Haas et al., in batches as in FedX.
 * @see {@link https://www.vldb.org/conf/1997/P276.PDF Haas et al., "Optimizing Queries across Diverse Data Sources," VLDB '97, pp. 276–285}
 * @see {@link https://doi.org/10.1007/978-3-642-25073-6_38 Schwarte et al., "FedX: Optimization Techniques for Federated Query Processing on Linked Data," ISWC 2011, pp. 601–616}
 */
export async function joinWithLookups(
  store: RdfSource<RdfQuad>,
  starts: PatternStart[],
  bindings: TermBinding[],
  limits?: ExecutionLimits,
): Promise<TermBinding[]> {
  const remaining = [...starts];
  const bound = boundVariables(bindings);
  let result = bindings;
  while (remaining.length > 0 && result.length > 0) {
    limits?.check();
    const { start, lookup } = nextPattern(remaining, bound, result, limits);
    remaining.splice(remaining.indexOf(start), 1);
    let entry = start.entry;
    if (entry === null && lookup !== null) {
      entry = await lookUpPattern(store, start, lookup, limits);
    }
    if (entry === null) {
      entry = await scanEntry(store, start.pattern, limits);
    }
    result = joinTriplePattern(result, entry, null, null, limits);
    variablesOf(start).forEach((name) => bound.add(name));
  }
  return result;
}

/** NextPattern is the pattern to join next, with the terms to look up, if any. */
interface NextPattern {
  start: PatternStart;
  lookup: Lookup | null;
}

function nextPattern(
  remaining: PatternStart[],
  bound: Set<string>,
  result: TermBinding[],
  limits?: ExecutionLimits,
): NextPattern {
  const joins = (start: PatternStart): boolean =>
    variablesOf(start).some((name) => bound.has(name));
  const cost = ({ entry }: PatternStart): number => {
    limits?.countWork(result.length);
    return scanEntryJoinCost(entry!, result, fallbackStats(entry!));
  };
  const short = remaining.filter((start) => start.entry !== null);
  const near = bound.size === 0 ? short : short.filter(joins);
  if (near.length > 0) {
    return { start: lowest(near, cost), lookup: null };
  }
  const long = remaining.filter((start) => start.entry === null);
  const lookups = long.flatMap((start): NextPattern[] => {
    const lookup = lookupFor(start, result, limits);
    return lookup === null ? [] : [{ start, lookup }];
  });
  if (lookups.length > 0) {
    return lowest(lookups, ({ lookup }) => lookupCost(lookup!));
  }
  const reachable = long.filter(joins);
  // Nothing here shares a variable with a short pattern: that is a cross join.
  const pool = reachable.length > 0 ? reachable : short;
  return {
    start: lowest(pool.length > 0 ? pool : long, scanCost),
    lookup: null,
  };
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
function scanCost({ entry, size, pattern }: PatternStart): number {
  if (entry !== null) {
    return entry.candidates.length;
  }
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
function variablesOf({ entry, pattern }: PatternStart): string[] {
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
