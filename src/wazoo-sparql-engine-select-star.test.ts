import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

/** selectVars runs a SELECT query over one quad and returns its head variables. */
async function selectVars(query: string): Promise<string[]> {
  const engine = new WazooSparqlEngine({ store: new MemoryStore() });
  await engine.execute({ query: 'INSERT DATA { <urn:a> <urn:q> "x" }' });
  const result = await engine.execute({ query });
  assert.ok(result.kind === "select");
  return result.data.head.vars;
}

const cases: Array<[string, string, string[]]> = [
  ["no match", "SELECT * WHERE { ?s <urn:p> ?o }", ["s", "o"]],
  [
    "OPTIONAL with no match",
    "SELECT * WHERE { ?s <urn:q> ?v OPTIONAL { ?s <urn:p> ?o } }",
    ["s", "v", "o"],
  ],
  ["BIND", "SELECT * WHERE { ?s <urn:p> ?o BIND(1 AS ?n) }", ["s", "o", "n"]],
  ["VALUES", "SELECT * WHERE { VALUES (?x ?y) { (UNDEF 1) } }", ["x", "y"]],
  [
    "a trailing VALUES",
    "SELECT * WHERE { ?s <urn:p> ?o } VALUES ?k { 1 }",
    ["s", "o", "k"],
  ],
  [
    "a subquery exposes only what it selects",
    "SELECT * WHERE { { SELECT ?s WHERE { ?s <urn:p> ?hidden } } }",
    ["s"],
  ],
  [
    "MINUS, FILTER and EXISTS bring nothing into scope",
    "SELECT * WHERE { ?s <urn:q> ?v MINUS { ?s <urn:p> ?m } " +
      "FILTER(?f || NOT EXISTS { ?s <urn:p> ?e }) }",
    ["s", "v"],
  ],
  [
    "GRAPH and a path",
    "SELECT * WHERE { GRAPH ?g { ?s <urn:p>+ ?o } }",
    ["g", "s", "o"],
  ],
  [
    "a blank node is not a variable",
    "SELECT * WHERE { _:b <urn:p> ?o }",
    ["o"],
  ],
  [
    "a variable predicate",
    "SELECT * WHERE { ?s ?p ?o FILTER(false) }",
    ["s", "p", "o"],
  ],
  [
    "UNION",
    "SELECT * WHERE { { ?a <urn:p> ?b } UNION { ?c <urn:p> ?d } }",
    ["a", "b", "c", "d"],
  ],
  [
    "a subquery's expression",
    "SELECT * WHERE { { SELECT (1 AS ?n) WHERE { ?s <urn:p> ?o } } }",
    ["n"],
  ],
  [
    "a subquery's own *",
    "SELECT * WHERE { { SELECT * WHERE { ?s <urn:p> ?o } VALUES ?k { 1 } } }",
    ["s", "o", "k"],
  ],
];

for (const [name, query, expected] of cases) {
  test(`SELECT * names every in-scope variable: ${name}`, async () => {
    assert.deepStrictEqual(await selectVars(query), expected);
  });
}
