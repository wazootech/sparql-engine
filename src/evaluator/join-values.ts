import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { bindingsCompatible } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { ValuePatternRow } from "@/parser/ast.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";

/** CELL_WORK is the work of reading one term of a VALUES block. */
const CELL_WORK = 8;

/**
 * joinValues joins solutions with the rows of a VALUES block: every compatible
 * pair merges into one binding, and duplicate rows stay duplicates.
 */
export function joinValues(
  bindings: TermBinding[],
  values: ValuePatternRow[],
  limits?: ExecutionLimits,
): TermBinding[] {
  const rows = valuesBindings(values, limits);
  const joined: TermBinding[] = [];
  for (const left of bindings) {
    joinRows(left, rows, joined, limits);
  }
  return joined;
}

/** joinRows adds the merge of one solution with each compatible row to `joined`. */
export function joinRows(
  left: TermBinding,
  rows: TermBinding[],
  joined: TermBinding[],
  limits?: ExecutionLimits,
): void {
  limits?.countComparisons(left, rows.length);
  for (const right of rows) {
    // The row of the block is mostly the one with fewer variables.
    if (bindingsCompatible(right, left)) {
      const merged = { ...left, ...right };
      limits?.countRow(merged);
      joined.push(merged);
    }
  }
}

/** valuesBindings reads the rows of a VALUES block. */
export function valuesBindings(
  values: ValuePatternRow[],
  limits?: ExecutionLimits,
): TermBinding[] {
  return values.map((row) => valuesBinding(row, limits));
}

/** valuesBinding reads one VALUES row; UNDEF leaves its variable unbound. */
function valuesBinding(
  row: ValuePatternRow,
  limits?: ExecutionLimits,
): TermBinding {
  const binding: TermBinding = {};
  const names = Object.keys(row);
  limits?.countWork(CELL_WORK * (1 + names.length));
  for (const name of names) {
    const term = row[name];
    if (term !== undefined) {
      binding[name.slice(1)] = sparqlTermToRdfTerm(term);
    }
  }
  return binding;
}
