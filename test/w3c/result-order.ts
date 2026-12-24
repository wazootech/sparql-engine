import type { SelectQuery } from "@/parser/mod.ts";
import {
  compareNumericValues,
  DataFactory,
  numericValue,
  XSD_STRING,
} from "@/term/mod.ts";
import type { CanonicalTerm, RecordTerm } from "./compare.ts";
import type { ResultRow } from "./result-file.ts";

/** Ordering is one ORDER BY condition of a parsed query. */
export type Ordering = NonNullable<SelectQuery["order"]>[number];

function numberOf(term: CanonicalTerm): number | bigint | null {
  if (term.datatype === undefined) return null;
  const datatype = DataFactory.namedNode(term.datatype);
  return numericValue(DataFactory.literal(term.value, datatype));
}

/**
 * compareKeys says whether SPARQL puts two sort values in a fixed order. It is
 * "unknown" where the specification leaves the order open.
 */
function compareKeys(
  a: CanonicalTerm | undefined,
  b: CanonicalTerm | undefined,
): "same" | "ordered" | "unknown" {
  if (JSON.stringify(a) === JSON.stringify(b)) return "same";
  // SPARQL orders unbound, blank nodes, IRIs and literals, in that sequence,
  // and gives triple terms no place among them.
  if (a?.termType === "Quad" || b?.termType === "Quad") return "unknown";
  if (a === undefined || b === undefined || a.termType !== b.termType) {
    return "ordered";
  }
  if (a.termType === "NamedNode") return "ordered";
  if (a.termType !== "Literal") return "unknown";
  const left = numberOf(a);
  const right = numberOf(b);
  if (left !== null && right !== null) {
    const difference = compareNumericValues(left, right);
    if (Number.isNaN(difference)) return "unknown";
    return difference === 0 ? "same" : "ordered";
  }
  const isString = (term: CanonicalTerm) =>
    !term.language && (term.datatype ?? XSD_STRING) === XSD_STRING;
  return isString(a) && isString(b) ? "ordered" : "unknown";
}

/** mustPrecede reports whether ORDER BY fixes the order of two solutions. */
function mustPrecede(a: ResultRow, b: ResultRow, order: Ordering[]): boolean {
  for (const { expression } of order) {
    // Only a sort value that is in the result can be checked.
    if (!("termType" in expression) || expression.termType !== "Variable") {
      return false;
    }
    const compared = compareKeys(a[expression.value], b[expression.value]);
    if (compared !== "same") return compared === "ordered";
  }
  return false;
}

/**
 * orderedPlaces gives each expected row the number of its group. A new group
 * starts only where every row before must precede every row after, so rows whose
 * order is open, as in a tie, may come in any order.
 */
export function orderedPlaces(rows: ResultRow[], order: Ordering[]): number[] {
  let place = 0;
  return rows.map((_, index) => {
    const later = rows.slice(index);
    const isBoundary = rows
      .slice(0, index)
      .every((row) => later.every((next) => mustPrecede(row, next, order)));
    if (index > 0 && isBoundary) place++;
    return place;
  });
}

/**
 * withPlaces puts the place of each position in front of its record, so rows
 * compare as equal only inside their own group.
 */
export function withPlaces(
  records: RecordTerm[][],
  places: number[],
): RecordTerm[][] {
  return records.map((record, index) => [
    { termType: "Variable", value: `place ${places[index]}` },
    ...record,
  ]);
}
