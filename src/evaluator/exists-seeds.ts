import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { termsOf } from "@/evaluator/exists-outer.ts";
import { joinKey } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { Pattern } from "@/parser/ast.ts";
import type { ValuePatternRow } from "@/parser/ast-expressions.ts";
import { addInScope, addTermVariables } from "@/parser/sparql-scope.ts";

/**
 * A nested group is evaluated on its own and then joined with the solutions
 * before it, of which EXISTS mostly has one. Seeds are the terms that those
 * solutions hold for variables that a run of joins in the group always binds.
 * Added just before that run, they let it look its matches up instead of reading
 * them all. seedRows returns null when there are no such variables.
 *
 * That leaves out only rows that would not join later. It shows the group
 * nothing of its siblings, as the joins bind those variables before an
 * expression, OPTIONAL or MINUS can use them. No row comes twice, as seeds are
 * distinct and every row holds all the terms of its seed.
 */
export function seedRows(
  joins: Pattern[],
  bindings: TermBinding[],
  limits: ExecutionLimits | undefined,
): TermBinding[] | null {
  if (bindings.length === 0) {
    return [];
  }
  const names = new Set<string>();
  for (const name of alwaysBound(joins)) {
    limits?.countWork(bindings.length);
    if (bindings.every((binding) => binding[name] !== undefined)) {
      names.add(name);
    }
  }
  if (names.size === 0) {
    return null;
  }
  const keyed = [...names];
  const seen = new CountedKeys(limits);
  const seeds: TermBinding[] = [];
  for (const binding of bindings) {
    const seed = termsOf(binding, names);
    if (seen.add(limits?.rowSize(seed) ?? 0, () => joinKey(seed, keyed))) {
      limits?.countRow(seed);
      seeds.push(seed);
    }
  }
  return seeds;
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
