import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import {
  bindingsCompatible,
  readBoundTerm,
  writeBoundTerm,
} from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { BgpPattern, SelectQuery } from "@/parser/ast.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { addInScope, addProjected } from "@/parser/sparql-scope.ts";

/**
 * SPARQL 1.1 §18.6 puts the outer solution's terms into the whole EXISTS
 * pattern, so they are visible at every depth. A nested group is still
 * evaluated on its own, so it must not see what its siblings bind. Nested
 * groups therefore start from an empty row, and the functions here add the
 * outer terms where a pattern or an expression uses them.
 */

/** nestedScope returns the scope of a group whose rows start out empty. */
export function nestedScope(scope: ExistsScope): ExistsScope {
  return scope.nested ? scope : { ...scope, nested: true };
}

/**
 * subqueryScope returns the scope of a subquery, which sees the outer terms of
 * only the variables it projects. An `(expression AS ?v)` is not one of them:
 * its ?v is another variable inside the subquery.
 */
export function subqueryScope(
  scope: ExistsScope,
  query: SelectQuery,
): ExistsScope {
  const names = new Set<string>();
  addProjected(query, names);
  for (const item of query.variables) {
    if ("variable" in item) {
      names.delete(item.variable.value);
    }
  }
  const solution = termsOf(scope.solution, names);
  return { ...scope, solution, nested: true };
}

/** visibleBinding returns a row with the outer terms an expression can use. */
export function visibleBinding(
  binding: TermBinding,
  scope: ExistsScope,
): TermBinding {
  if (!scope.nested) {
    return binding;
  }
  const visible: TermBinding = { ...scope.solution, ...binding };
  scope.limits?.countWork(1);
  scope.limits?.countCopy(visible);
  scope.limits?.blankNodes.keep(binding, visible);
  return visible;
}

/** withOuterTerms adds the outer terms of the variables that a BGP matches. */
export function withOuterTerms(
  pattern: BgpPattern,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  if (!scope.nested) {
    return bindings;
  }
  const names = new Set<string>();
  addInScope(pattern, names);
  const outer = termsOf(scope.solution, names);
  if (Object.keys(outer).length === 0) {
    return bindings;
  }
  return bindings.map((binding): TermBinding => {
    const row: TermBinding = { ...outer, ...binding };
    scope.limits?.countRow(row);
    return row;
  });
}

/** agreeingRows keeps the rows that have no other term for an outer variable. */
export function agreeingRows(
  rows: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  if (!scope.nested) {
    return rows;
  }
  return rows.filter((row) => {
    scope.limits?.countComparisons(row, 1);
    return bindingsCompatible(row, scope.solution);
  });
}

/** termsOf returns the terms that a row holds for some variables. */
export function termsOf(row: TermBinding, names: Set<string>): TermBinding {
  const terms: TermBinding = {};
  for (const name of names) {
    const term: RdfTerm | undefined = readBoundTerm(row, name);
    if (term !== undefined) {
      writeBoundTerm(terms, name, term);
    }
  }
  return terms;
}
