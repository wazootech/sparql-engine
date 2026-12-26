import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { DataFactory } from "@/term/mod.ts";

const { namedNode, literal, quad } = DataFactory;
const iri = (name: string): RdfTerm => namedNode(`http://e/${name}`);
const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/**
 * people have a type, a name, one of 50 teams, and know one of the first 1,000. A
 * quarter is on call.
 */
export function people(count: number): RdfQuad[] {
  const quads: RdfQuad[] = [];
  for (let index = 0; index < count; index++) {
    const person = iri(`p${index}`);
    quads.push(
      quad(person, namedNode(TYPE), iri("Person")),
      quad(person, iri("name"), literal(`N${index}`)),
      quad(person, iri("team"), iri(`team${index % 50}`)),
      quad(person, iri("knows"), iri(`p${(index * 7) % 1000}`)),
    );
    if (index % 4 === 0) {
      quads.push(quad(person, iri("on"), iri("call")));
    }
  }
  return quads;
}

/** short names a term by the end of its IRI, and any term as "?". */
export const short = (term: RdfTerm | null): string =>
  term === null ? "?" : term.value.replace(/^.*[/#]/, "") || "default";
