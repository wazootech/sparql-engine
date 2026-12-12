import type { CanonicalTerm } from "./compare.ts";

export function recordsOf(
  bindings: Record<string, CanonicalTerm>[],
): CanonicalTerm[][] {
  return bindings.map((record) =>
    Object.keys(record)
      .sort()
      .map((name) => record[name]),
  );
}

/* ------------------------------------------------------------------ */
/* Reference result parsing.                                          */
/* ------------------------------------------------------------------ */

export function srjValueToCanonical(raw: unknown): CanonicalTerm {
  const value = raw as {
    type: string;
    value: unknown;
    "xml:lang"?: string;
    "its:dir"?: string;
    datatype?: string;
  };
  switch (value.type) {
    case "uri":
      return { termType: "NamedNode", value: String(value.value) };
    case "bnode":
      return { termType: "BlankNode", value: String(value.value) };
    case "literal": {
      const canonical: CanonicalTerm = {
        termType: "Literal",
        value: String(value.value),
      };
      if (value["xml:lang"]) {
        canonical.language = value["xml:lang"];
        if (value["its:dir"]) canonical.direction = value["its:dir"];
      } else if (value.datatype && value.datatype !== XSD_STRING) {
        canonical.datatype = value.datatype;
      }
      return canonical;
    }
    case "triple": {
      const triple = value.value as {
        subject: unknown;
        predicate: unknown;
        object: unknown;
      };
      return {
        termType: "Quad",
        value: "",
        subject: srjValueToCanonical(triple.subject),
        predicate: srjValueToCanonical(triple.predicate),
        object: srjValueToCanonical(triple.object),
      };
    }
    default:
      throw new Error(`Unknown srj value type: ${value.type}`);
  }
}

const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";
