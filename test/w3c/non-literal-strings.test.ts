import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const XSD_STRING = "<http://www.w3.org/2001/XMLSchema#string>";
const DATA =
  'INSERT DATA { <urn:s> <urn:b> _:x ; <urn:i> <urn:o> ; <urn:l> "lit" }';
const BLANK_AND_LITERAL = "{ <urn:s> <urn:b> ?o } UNION { <urn:s> <urn:l> ?o }";
const IRI_AND_LITERAL = "{ <urn:s> <urn:i> ?o } UNION { <urn:s> <urn:l> ?o }";

/** Each case selects ?x from one row; undefined means ?x stays unbound. */
const cases: Array<[string, string, string | undefined]> = [
  [
    "xsd:string of a stored blank node",
    `SELECT (${XSD_STRING}(?o) AS ?x) WHERE { <urn:s> <urn:b> ?o }`,
    undefined,
  ],
  [
    "xsd:string of a fresh blank node",
    `SELECT (${XSD_STRING}(BNODE()) AS ?x) WHERE {}`,
    undefined,
  ],
  [
    "xsd:string of a triple term",
    `SELECT (${XSD_STRING}(<<( <urn:s> <urn:p> <urn:o> )>>) AS ?x) WHERE {}`,
    undefined,
  ],
  [
    "xsd:string of an IRI",
    `SELECT (${XSD_STRING}(?o) AS ?x) WHERE { <urn:s> <urn:i> ?o }`,
    "urn:o",
  ],
  [
    "GROUP_CONCAT over a blank node and a literal",
    `SELECT (GROUP_CONCAT(?o) AS ?x) WHERE { ${BLANK_AND_LITERAL} }`,
    undefined,
  ],
  [
    "GROUP_CONCAT over an IRI and a literal",
    `SELECT (GROUP_CONCAT(?o) AS ?x) WHERE { ${IRI_AND_LITERAL} }`,
    undefined,
  ],
  [
    "GROUP_CONCAT of STR over an IRI and a literal",
    `SELECT (GROUP_CONCAT(STR(?o); SEPARATOR = "|") AS ?x) ` +
      `WHERE { VALUES ?o { <urn:o> "lit" } }`,
    "urn:o|lit",
  ],
];

for (const [name, query, expected] of cases) {
  test(`${name} is ${expected === undefined ? "unbound" : "a string"}`, async () => {
    const engine = new WazooSparqlEngine({ store: new MemoryStore() });
    await engine.execute({ query: DATA });

    const result = await engine.execute({ query });

    assert.ok(result.kind === "select");
    const rows = result.data.results.bindings;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].x?.value, expected);
  });
}
