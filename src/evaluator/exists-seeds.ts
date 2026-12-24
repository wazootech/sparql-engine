import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { largestRead } from "@/evaluator/exists-read-size.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { copyBoundTerm, joinKey } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { Pattern } from "@/parser/ast.ts";
import type { ValuePatternRow } from "@/parser/ast-expressions.ts";
import { addInScope, addTermVariables } from "@/parser/sparql-scope.ts";

/**
 * A nested group is evaluated on its own and then joined with its siblings, the
 * solutions before it, of which EXISTS mostly has one. Seeds are the terms that
 * the siblings hold for variables that a run of joins in the group always binds.
 * Added just before that run, they let it look its matches up instead of reading
 * them all.
 *
 * That leaves out only rows that would not join later. It shows the group
 * nothing of its siblings, as the joins bind those variables before an
 * expression, OPTIONAL or MINUS can use them. No row comes twice, as seeds are
 * distinct and every row holds all the terms of its seed.
 */

/**
 * LOOKUP_COST is how many quads a join reads in about the time of one lookup.
 * With more than a quarter as many seeds as matches, reading them all is faster.
 */
const LOOKUP_COST = 4;

/** withSeeds adds seeds to a group's rows, unless that would cost more. */
export function withSeeds(
  rows: TermBinding[],
  joins: Pattern[],
  siblings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { limits, solution } = scope;
  const names = new Set<string>();
  for (const name of alwaysBound(joins)) {
    // Every row holds the terms of the outer solution already.
    if (solution[name] === undefined) {
      limits?.countWork(siblings.length);
      if (siblings.every((sibling) => sibling[name] !== undefined)) {
        names.add(name);
      }
    }
  }
  if (
    names.size === 0 ||
    (siblings.length > 1 &&
      LOOKUP_COST * siblings.length > largestRead(joins, names, scope))
  ) {
    return rows;
  }
  const seeds = distinctTerms(siblings, names, limits);
  const pairs = rows.length * seeds.length;
  const free = Math.max(rows.length, seeds.length, scope.candidates.length);
  return pairs > free
    ? rows
    : (innerJoin(rows, seeds, limits) as unknown as TermBinding[]);
}

/** distinctTerms returns the terms that rows hold for some variables. */
function distinctTerms(
  rows: TermBinding[],
  names: Set<string>,
  limits: ExecutionLimits | undefined,
): TermBinding[] {
  const keyed = [...names];
  const seen = new CountedKeys(limits);
  const distinct: TermBinding[] = [];
  for (const row of rows) {
    const terms: TermBinding = {};
    for (const name of keyed) {
      copyBoundTerm(row, terms, name);
    }
    if (seen.add(limits?.rowSize(terms) ?? 0, () => joinKey(terms, keyed))) {
      limits?.countRow(terms);
      distinct.push(terms);
    }
  }
  return distinct;
}

/** joinsFrom returns the run of joins that starts at an index. */
export function joinsFrom(patterns: Pattern[], start: number): Pattern[] {
  let end = start;
  while (end < patterns.length && isJoin(patterns[end])) {
    end++;
  }
  return patterns.slice(start, end);
}

/** isJoin reports whether a pattern only joins its rows with those before it. */
export function isJoin(pattern: Pattern): boolean {
  return (
    pattern.type !== "filter" &&
    pattern.type !== "bind" &&
    pattern.type !== "optional" &&
    pattern.type !== "minus"
  );
}

/** alwaysBound returns the variables bound in every row of a pattern list. */
function alwaysBound(patterns: Pattern[]): Set<string> {
  const names = new Set<string>();
  for (const pattern of patterns) {
    if (pattern.type === "bgp") {
      addInScope(pattern, names);
    } else if (pattern.type === "graph") {
      addTermVariables(pattern.name, names);
      addAll(alwaysBound(pattern.patterns), names);
    } else if (pattern.type === "group") {
      addAll(alwaysBound(pattern.patterns), names);
    } else if (pattern.type === "union") {
      const branches = pattern.patterns.map((branch) => alwaysBound([branch]));
      addAll(inEvery(branches), names);
    } else if (pattern.type === "values") {
      addAll(inEvery(pattern.values.map(definedNames)), names);
    }
  }
  return names;
}

/** definedNames returns the variables of a VALUES row that are not UNDEF. */
function definedNames(row: ValuePatternRow): Set<string> {
  const names = Object.keys(row).filter((name) => row[name] !== undefined);
  return new Set(names.map((name) => name.slice(1)));
}

/** inEvery returns the names that are in every set. */
function inEvery(sets: Set<string>[]): Set<string> {
  const names = new Set<string>();
  if (sets.length > 0) {
    for (const name of sets[0]) {
      if (sets.every((set) => set.has(name))) {
        names.add(name);
      }
    }
  }
  return names;
}

function addAll(names: Set<string>, into: Set<string>): void {
  for (const name of names) {
    into.add(name);
  }
}
