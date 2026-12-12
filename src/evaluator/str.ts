import type { RdfLiteral, RdfTerm } from "@/parser/rdf-terms.ts";
import { DataFactory } from "@/term/data-factory.ts";

/** str returns a literal's lexical form or an IRI's string form (SPARQL 1.1 §17.4.2.5). */
export function str(value: RdfTerm | undefined): RdfLiteral | undefined {
  if (value?.termType === "Literal" || value?.termType === "NamedNode") {
    return DataFactory.literal(value.value);
  }
  return undefined;
}
