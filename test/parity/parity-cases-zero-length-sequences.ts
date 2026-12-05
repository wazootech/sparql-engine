import { DataFactory } from "@/term/mod.ts";
import type { ParityQueryKind, ParityTestCase } from "./parity-harness.ts";

const { namedNode, quad } = DataFactory;
const edge = [quad(namedNode("urn:a"), namedNode("urn:p"), namedNode("urn:b"))];

// A sequence is a join on hidden variables (SPARQL 1.1 §18.2.2.4), and a
// zero-length step between two variables matches only terms of the graph
// (§18.4), so <urn:c>, which the graph does not hold, can't pass through one.
function over(
  name: string,
  kind: ParityQueryKind,
  query: string,
): ParityTestCase {
  return { name: `zero-length sequence - ${name}`, kind, query, quads: edge };
}

export const zeroLengthSequenceCases: ParityTestCase[] = [
  over(
    "backward",
    "select",
    "SELECT ?y WHERE { ?y (<urn:p>*/<urn:p>*) <urn:c> }",
  ),
  over(
    "forward",
    "select",
    "SELECT ?y WHERE { <urn:c> (<urn:p>*/<urn:p>*) ?y }",
  ),
  over(
    "with ?",
    "select",
    "SELECT ?y WHERE { <urn:c> (<urn:p>*/<urn:p>?) ?y }",
  ),
  over(
    "inverse",
    "select",
    "SELECT ?y WHERE { <urn:c> ^(<urn:p>*/<urn:p>*) ?y }",
  ),
  over(
    "inside an alternative",
    "select",
    "SELECT ?y WHERE { <urn:c> ((<urn:p>*/<urn:p>*)|<urn:q>) ?y }",
  ),
  over(
    "inside +",
    "select",
    "SELECT ?y WHERE { <urn:c> (<urn:p>*/<urn:p>*)+ ?y }",
  ),
  over(
    "inside *",
    "select",
    "SELECT ?y WHERE { <urn:c> (<urn:p>*/<urn:p>*)* ?y }",
  ),
  over("two fixed ends", "ask", "ASK { <urn:c> (<urn:p>*/<urn:p>*) <urn:c> }"),
  over(
    "three steps between fixed ends",
    "ask",
    "ASK { <urn:c> (<urn:p>*/<urn:p>*/<urn:p>*) <urn:c> }",
  ),
  over(
    "nested sequence between fixed ends",
    "ask",
    "ASK { <urn:c> (<urn:p>*/(<urn:p>*/<urn:p>*)) <urn:c> }",
  ),
  over(
    "inside EXISTS",
    "ask",
    "ASK { FILTER EXISTS { ?y (<urn:p>*/<urn:p>*) <urn:c> } }",
  ),
  over(
    "over graph terms",
    "select",
    "SELECT ?y WHERE { ?y (<urn:p>*/<urn:p>*) <urn:b> }",
  ),
];
