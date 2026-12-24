import type { RdfStore } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * Which graphs a subquery reads (issue #398): its plain patterns stay in the
 * active graph, and GRAPH ranges over every named graph of the dataset.
 *
 * Oxigraph and Comunica give the same answers, except for the cases marked
 * "spec": there they leave the outer ?g unbound, where SPARQL 1.1 §18.6 binds
 * it to each named graph.
 */

const PREFIX = "PREFIX : <http://e/> ";
const DATA =
  ":d :p 0 . :a :q :a . GRAPH :g { :a :p 1 . :a :q :b } GRAPH :h { :b :p 2 }";

/** GraphCase is a query or update and the rows or added quads it must give. */
type GraphCase = [name: string, text: string, expected: string[]];

async function loadedStore(): Promise<MemoryStore> {
  const store = new MemoryStore();
  const engine = new WazooSparqlEngine({ store });
  await engine.execute({ query: `${PREFIX}INSERT DATA { ${DATA} }` });
  return store;
}

const short = (value: unknown): string =>
  String(value).replace("http://e/", ":");

/** rows renders each solution as its bound variables, in name order. */
async function rows(store: RdfStore, query: string): Promise<string[]> {
  const engine = new WazooSparqlEngine({ store });
  const result = await engine.execute({ query: PREFIX + query });
  if (result.kind !== "select") {
    throw new Error(`expected select, got ${result.kind}`);
  }
  return result.data.results.bindings
    .map((binding) =>
      Object.keys(binding)
        .sort()
        .map((name) => `${name}=${short(binding[name].value)}`)
        .join(" "),
    )
    .sort();
}

const queryCases: GraphCase[] = [
  [
    "explicit variable",
    "SELECT ?x { { SELECT ?x { GRAPH ?g { ?x :p ?y } } } }",
    ["x=:a", "x=:b"],
  ],
  [
    "SELECT *",
    "SELECT * { { SELECT * { GRAPH ?g { ?x :p ?y } } } }",
    ["g=:g x=:a y=1", "g=:h x=:b y=2"],
  ],
  [
    "projected ?g",
    "SELECT ?g ?x { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    ["g=:g x=:a", "g=:h x=:b"],
  ],
  [
    "two levels of nesting",
    "SELECT ?g ?x { { SELECT ?g ?x { { SELECT * { GRAPH ?g { ?x :p ?y } } } } } }",
    ["g=:g x=:a", "g=:h x=:b"],
  ],
  [
    "aggregate over GRAPH ?g",
    "SELECT ?n { { SELECT (COUNT(*) AS ?n) { GRAPH ?g { ?x :p ?y } } } }",
    ["n=2"],
  ],
  [
    "plain pattern stays in the default graph",
    "SELECT ?x { { SELECT ?x { ?x :p ?y } } }",
    ["x=:d"],
  ],
  [
    "plain pattern stays in GRAPH :g, two levels down",
    "SELECT ?x { GRAPH :g { { SELECT ?x { { SELECT ?x { ?x :p ?y } } } } } }",
    ["x=:a"],
  ],
  [
    "plain pattern stays in each GRAPH ?g",
    "SELECT ?g ?x { GRAPH ?g { { SELECT ?x { ?x :p ?y } } } }",
    ["g=:g x=:a", "g=:h x=:b"],
  ],
  [
    "GRAPH ?h inside GRAPH :g",
    "SELECT * { GRAPH :g { { SELECT ?h ?x ?z { ?z :q :b . GRAPH ?h { ?x :p ?y } } } } }",
    ["h=:g x=:a z=:a", "h=:h x=:b z=:a"],
  ],
  [
    "GRAPH ?h inside GRAPH ?g (spec)",
    "SELECT * { GRAPH ?g { { SELECT ?h ?x { GRAPH ?h { ?x :p ?y } } } } }",
    ["g=:g h=:g x=:a", "g=:g h=:h x=:b", "g=:h h=:g x=:a", "g=:h h=:h x=:b"],
  ],
  [
    "the same ?g inside and outside",
    "SELECT * { GRAPH ?g { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } } }",
    ["g=:g x=:a", "g=:h x=:b"],
  ],
  [
    "FROM alone has no named graphs",
    "SELECT ?g ?x FROM :g { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    [],
  ],
  [
    "FROM NAMED limits GRAPH ?g",
    "SELECT ?g ?x FROM NAMED :h { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    ["g=:h x=:b"],
  ],
  [
    "FROM with FROM NAMED",
    "SELECT * FROM :g FROM NAMED :h { { SELECT ?d ?g ?x { ?d :p 1 . GRAPH ?g { ?x :p ?y } } } }",
    ["d=:a g=:h x=:b"],
  ],
  [
    "subquery with GRAPH ?h inside EXISTS inside GRAPH :g",
    "SELECT ?x { GRAPH :g { ?x :p ?v FILTER EXISTS { { SELECT ?h { GRAPH ?h { :b :p ?y } } } } } }",
    ["x=:a"],
  ],
  [
    "FROM NAMED limits a subquery inside EXISTS",
    "SELECT ?x FROM :g FROM NAMED :g { ?x :p ?v FILTER EXISTS { { SELECT ?h { GRAPH ?h { :b :p ?y } } } } }",
    [],
  ],
  [
    "EXISTS with GRAPH ?g inside a subquery",
    "SELECT ?x { { SELECT ?x { ?x :p ?v FILTER EXISTS { GRAPH ?g { :b :p ?y } } } } }",
    ["x=:d"],
  ],
  [
    "EXISTS with GRAPH :h inside a subquery inside GRAPH :g",
    "SELECT ?x { GRAPH :g { { SELECT ?x { ?x :p ?v FILTER EXISTS { GRAPH :h { ?z :p 2 } } } } } }",
    ["x=:a"],
  ],
  [
    "projected EXISTS reads the active graph, not the default graph",
    "SELECT * { GRAPH :g { { SELECT ?x (EXISTS { ?x :q :b } AS ?in) (EXISTS { ?x :q :a } AS ?out) { ?x :p ?v } } } }",
    ["in=true out=false x=:a"],
  ],
  [
    "HAVING EXISTS reads the active graph",
    "SELECT ?x { GRAPH :g { { SELECT ?x { ?x :p ?v } GROUP BY ?x HAVING (EXISTS { ?x :q :b }) } } }",
    ["x=:a"],
  ],
];

for (const [name, query, expected] of queryCases) {
  test(`subquery graphs - ${name}`, async () => {
    const store = await loadedStore();
    assert.deepStrictEqual(await rows(store, query), expected);
    // A store with only match() has no version, so nothing is cached.
    const matchOnly = {
      match: store.match.bind(store),
    } as unknown as RdfStore;
    assert.deepStrictEqual(await rows(matchOnly, query), expected);
  });
}

const updateCases: GraphCase[] = [
  [
    "WHERE subquery",
    "INSERT { ?x :r ?g } WHERE { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    [":a :g", ":b :h"],
  ],
  [
    "USING alone has no named graphs",
    "INSERT { ?x :r ?g } USING :g WHERE { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    [],
  ],
  [
    "USING sets the graph of a plain subquery pattern",
    "INSERT { ?x :r :o } USING :g WHERE { { SELECT ?x { ?x :p ?y } } }",
    [":a :o"],
  ],
  [
    "USING NAMED limits GRAPH ?g",
    "INSERT { ?x :r ?g } USING NAMED :h WHERE { { SELECT ?g ?x { GRAPH ?g { ?x :p ?y } } } }",
    [":b :h"],
  ],
  [
    "WITH sets the graph of a plain subquery pattern",
    "WITH :g INSERT { ?x :r :o } WHERE { { SELECT ?x { ?x :p ?y } } }",
    [":a :o :g"],
  ],
  [
    "WITH leaves every named graph to a subquery",
    "WITH :g INSERT { ?x :r ?h } WHERE { { SELECT ?h ?x { GRAPH ?h { ?x :p ?y } } } }",
    [":a :g :g", ":b :h :g"],
  ],
  [
    "WITH leaves every named graph to GRAPH ?h",
    "WITH :g INSERT { ?x :r ?h } WHERE { GRAPH ?h { ?x :p ?y } }",
    [":a :g :g", ":b :h :g"],
  ],
  [
    "WITH leaves every named graph to EXISTS",
    "WITH :g INSERT { ?x :r :o } WHERE { ?x :p ?y FILTER EXISTS { GRAPH :h { ?z :p 2 } } }",
    [":a :o :g"],
  ],
  [
    "a later operation sees what an earlier one wrote",
    "WITH :g INSERT { :c :p 3 } WHERE { FILTER EXISTS { ?x :q :b } } ; " +
      "WITH :g INSERT { ?x :r :o } WHERE { ?x :p 1 FILTER EXISTS { GRAPH ?h { :c :p 3 } } }",
    [":a :o :g"],
  ],
];

for (const [name, update, expected] of updateCases) {
  test(`update graphs - ${name}`, async () => {
    const store = await loadedStore();
    const engine = new WazooSparqlEngine({ store });
    await engine.execute({ query: PREFIX + update });
    const added = [...store.getQuads(null, null, null, null)]
      .filter((item) => item.predicate.value === "http://e/r")
      .map((item) =>
        [item.subject, item.object, item.graph]
          .map((term) => short(term.value))
          .join(" ")
          .trim(),
      );
    assert.deepStrictEqual(added.sort(), expected);
  });
}
