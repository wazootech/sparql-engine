import { normalizeDecimalLexicalForm } from "../parity/parity-canonical.ts";

/**
 * Result canonicalization for the expression differential test. Each rule here
 * is a documented, intended difference between sparql-engine and Oxigraph that
 * says nothing about correctness; anything else that differs is a failure.
 */

const XSD = "http://www.w3.org/2001/XMLSchema#";

/** DERIVED_INTEGER_TYPES are the generated types derived from xsd:integer. */
const DERIVED_INTEGER_TYPES = new Set(["int", "long"]);

/** ResultTerm is one engine's value for ?x, reduced to what is compared. */
export interface ResultTerm {
  termType: "Literal" | "NamedNode" | "BlankNode";
  value: string;
  /** datatype is the datatype IRI, or undefined where the engine omits it. */
  datatype?: string;
  language?: string;
}

/**
 * canonicalTerm renders a term for comparison.
 *
 * - A simple literal is shown as xsd:string by Oxigraph and without a datatype
 *   in sparql-engine's JSON results; both mean xsd:string (RDF 1.1).
 * - Language tags compare case-insensitively (BCP 47; RDF 1.1 §3.3), and
 *   Oxigraph lowercases them while sparql-engine keeps them as written.
 * - An xsd:decimal compares without trailing fractional zeros: sparql-engine
 *   keeps a decimal constant as written ("-2.0"), Oxigraph prints "-2", and
 *   SPARQL fixes no lexical form for a computed decimal.
 * - An xsd:double or xsd:float compares by its numeric value, since the
 *   engines spell doubles differently ("1.5E0" and "1.5").
 * - A type derived from xsd:integer shows as xsd:integer: Oxigraph reports
 *   xsd:integer even for a constant passed through unchanged, such as
 *   BIND("0"^^xsd:int AS ?x), where sparql-engine rightly keeps the term.
 *   Arithmetic results are xsd:integer in both.
 */
export function canonicalTerm(term: ResultTerm | undefined): string {
  if (term === undefined) {
    return "UNBOUND";
  }
  if (term.termType !== "Literal") {
    return `${term.termType}:${term.value}`;
  }
  if (term.language !== undefined && term.language !== "") {
    return `${term.value}@${term.language.toLowerCase()}`;
  }
  const datatype = term.datatype ?? `${XSD}string`;
  const type = datatype.startsWith(XSD) ? datatype.slice(XSD.length) : datatype;
  if (DERIVED_INTEGER_TYPES.has(type)) {
    return `${term.value}^^integer`;
  }
  if (type === "decimal") {
    return `${normalizeDecimalLexicalForm(term.value)}^^decimal`;
  }
  if (type === "double" || type === "float") {
    return `${floatingValue(term.value, type === "float")}^^${type}`;
  }
  return `${term.value}^^${type}`;
}

/** floatingValue parses a double or float spelling as a number's string. */
function floatingValue(text: string, singlePrecision: boolean): string {
  const trimmed = text.trim();
  if (trimmed === "INF" || trimmed === "+INF") {
    return "Infinity";
  }
  if (trimmed === "-INF") {
    return "-Infinity";
  }
  const numeric = Number(trimmed);
  const value = singlePrecision ? Math.fround(numeric) : numeric;
  return Object.is(value, -0) ? "-0" : String(value);
}
