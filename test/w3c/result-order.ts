import type { SelectQuery } from "@/parser/mod.ts";
import {
  compareNumericValues,
  DataFactory,
  numericValue,
  XSD_BOOLEAN,
  XSD_DATETIME,
  XSD_STRING,
} from "@/term/mod.ts";
import { orderTypedValues } from "@/term/typed-value.ts";
import type { CanonicalTerm } from "./compare.ts";
import type { ResultRow } from "./result-file.ts";

/** Ordering is one ORDER BY condition of a parsed query. */
export type Ordering = NonNullable<SelectQuery["order"]>[number];

/** TERM_RANKS is the sequence SPARQL sorts kinds of terms in, after unbound. */
const TERM_RANKS = ["BlankNode", "NamedNode", "Literal"];

function compareText(a: string, b: string): number {
  // UTF-8 bytes sort as code points do, which UTF-16 units do not.
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** compareLiterals orders two literals as `<` does, or returns null. */
function compareLiterals(a: CanonicalTerm, b: CanonicalTerm): number | null {
  if (a.language || b.language) return null;
  const types = [a.datatype ?? XSD_STRING, b.datatype ?? XSD_STRING];
  if (types.every((type) => type === XSD_STRING)) {
    return compareText(a.value, b.value);
  }
  const [left, right] = [a, b].map((term, index) =>
    DataFactory.literal(term.value, DataFactory.namedNode(types[index])),
  );
  const leftNumber = numericValue(left);
  const rightNumber = numericValue(right);
  if (leftNumber !== null && rightNumber !== null) {
    const difference = compareNumericValues(leftNumber, rightNumber);
    return Number.isNaN(difference) ? null : difference;
  }
  const isTyped = [XSD_BOOLEAN, XSD_DATETIME].includes(types[0]);
  return isTyped && types[0] === types[1]
    ? (orderTypedValues(left, right) ?? null)
    : null;
}

/**
 * compareKeys orders two sort values: negative, zero or positive, or null where
 * the specification leaves the order open.
 */
function compareKeys(
  a: CanonicalTerm | undefined,
  b: CanonicalTerm | undefined,
): number | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return 0;
  // Unbound comes first. A triple term has no place among the other kinds.
  if (a?.termType === "Quad" || b?.termType === "Quad") return null;
  if (a === undefined || b === undefined) return a === undefined ? -1 : 1;
  if (a.termType !== b.termType) {
    return TERM_RANKS.indexOf(a.termType) - TERM_RANKS.indexOf(b.termType);
  }
  if (a.termType === "NamedNode") return compareText(a.value, b.value);
  return a.termType === "Literal" ? compareLiterals(a, b) : null;
}

/** mustFollow reports whether ORDER BY puts row a after row b. */
function mustFollow(a: ResultRow, b: ResultRow, order: Ordering[]): boolean {
  for (const { expression, descending } of order) {
    if (!("termType" in expression)) return false;
    const compared = compareKeys(a[expression.value], b[expression.value]);
    if (compared === null) return false;
    if (compared !== 0) return descending ? compared < 0 : compared > 0;
  }
  return false;
}

/**
 * isInOrder reports whether no row comes after one that ORDER BY puts later.
 * Every pair is checked, so a pair whose order is open does not hide others.
 * The order is checked up to the first condition that is not a variable of the
 * result, because the result does not hold its values.
 */
export function isInOrder(
  rows: ResultRow[],
  variables: string[],
  order: Ordering[],
): boolean {
  const open = order.findIndex(
    ({ expression }) =>
      !("termType" in expression) ||
      expression.termType !== "Variable" ||
      !variables.includes(expression.value),
  );
  const checked = open === -1 ? order : order.slice(0, open);
  return rows.every((row, index) =>
    rows.slice(index + 1).every((later) => !mustFollow(row, later, checked)),
  );
}
