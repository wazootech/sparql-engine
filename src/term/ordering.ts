import type {
  RdfBaseQuad,
  RdfBlankNode,
  RdfLiteral,
  RdfNamedNode,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { termKey } from "./identity.ts";
import {
  compareNumericValues,
  NUMERIC_DATATYPES,
  numericValue,
  XSD_STRING,
} from "./numeric.ts";
import { sortTypedValues } from "./typed-value.ts";

/**
 * compareStrings orders two strings by codepoint comparison.
 */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * literalDatatype returns the effective datatype of a literal for ordering:
 * plain literals are treated as xsd:string, matching SPARQL 1.1 result
 * semantics and the reference engines.
 */
function literalDatatype(literal: RdfLiteral): string {
  return literal.datatype?.value ?? XSD_STRING;
}

/**
 * compareLiterals orders two literals: numerically for literals of any
 * numeric datatype in the XSD hierarchy (integer/decimal/float/double —
 * MIN(1, 2.2) is 1), then by datatype IRI (plain literals counting as
 * xsd:string), then by codepoint comparison of the lexical forms. This
 * matches the SPARQL 1.1 §12.4 ordering rules as implemented by the
 * reference engines, including the lang-tagged (rdf:langString) case.
 */
function compareLiterals(a: RdfLiteral, b: RdfLiteral): number {
  const da = literalDatatype(a);
  const db = literalDatatype(b);
  const an = NUMERIC_DATATYPES.has(da) ? numericValue(a) : null;
  const bn = NUMERIC_DATATYPES.has(db) ? numericValue(b) : null;
  // See docs/05-testing.md for the Comunica version.
  // Numeric literals order by value across the whole XSD numeric hierarchy
  // (MIN(1, 2.2) is 1), and numerically equal literals compare equal (0)
  // regardless of datatype — matching Comunica's equality-first comparator,
  // so ORDER BY ties and MIN/MAX ties keep the first-seen term.
  if (an !== null && bn !== null) {
    // NaN has no value order; ORDER BY still needs one, so it sorts last among
    // numbers.
    const order = compareNumericValues(an, bn);
    return Number.isNaN(order)
      ? Number(Number.isNaN(an)) - Number(Number.isNaN(bn))
      : order;
  }
  // Booleans, dates, times and durations of one family order by value.
  const typed = sortTypedValues(a, b);
  if (typed !== null) {
    return typed;
  }
  if (da !== db) {
    return compareStrings(da, db);
  }
  const byValue = compareStrings(a.value, b.value);
  if (byValue !== 0) return byValue;
  // Directional language-tagged strings (rdf:dirLangString) that share a
  // lexical form order deterministically by direction.
  return compareStrings(a.direction ?? "", b.direction ?? "");
}

/**
 * compareRdfTerms orders two RDF terms (or undefined for an unbound
 * variable) per SPARQL 1.1 §12.4: unbound sorts lowest, then blank nodes,
 * then IRIs, then literals, then triple terms (per RDF 1.2's total order).
 * Literals order by datatype IRI first (plain literals counting as
 * xsd:string), numerically within the same numeric datatype, then by lexical
 * form. Triple terms order lexicographically by subject, predicate, then
 * object, recursively. Blank-node labels and the relative order of terms the
 * spec leaves undefined are compared deterministically. Returns a negative,
 * zero, or positive number suitable for Array.prototype.sort.
 *
 * Prior art: the ordering rules are SPARQL 1.1 §12.4 (ORDER BY), with the
 * cross-datatype numeric comparisons following the XPath 2.0 value
 * ordering the spec delegates to.
 * @see {@link https://www.w3.org/TR/sparql11-query/ Harris & Seaborne (eds.), "SPARQL 1.1 Query Language," W3C Recommendation, 2013}
 * @see {@link https://www.w3.org/TR/2010/REC-xpath-functions-20101214/ Malhotra, Melton & Walsh (eds.), "XQuery 1.0 and XPath 2.0 Functions and Operators (Second Edition)," W3C Recommendation, 2010}
 */
export function compareRdfTerms(
  a: RdfTerm | undefined,
  b: RdfTerm | undefined,
): number {
  if (a === undefined) {
    return b === undefined ? 0 : -1;
  }
  if (b === undefined) {
    return 1;
  }
  const rank = (term: RdfTerm): number => {
    switch (term.termType) {
      case "BlankNode":
        return 0;
      case "NamedNode":
        return 1;
      case "Literal":
        return 2;
      default:
        // Quad (RDF-star) and other extension terms: implementation-defined.
        return 3;
    }
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) {
    return ra - rb;
  }
  switch (a.termType) {
    case "BlankNode":
      return compareStrings(a.value, (b as RdfBlankNode).value);
    case "NamedNode":
      return compareStrings(a.value, (b as RdfNamedNode).value);
    case "Literal":
      return compareLiterals(a as RdfLiteral, b as RdfLiteral);
    case "Quad": {
      // Triple terms order lexicographically by subject, predicate, then
      // object (recursively), ignoring the graph component.
      const qa = a as RdfBaseQuad;
      const qb = b as RdfBaseQuad;
      return (
        compareRdfTerms(qa.subject, qb.subject) ||
        compareRdfTerms(qa.predicate, qb.predicate) ||
        compareRdfTerms(qa.object, qb.object)
      );
    }
    default:
      return compareStrings(termKey(a), termKey(b));
  }
}
