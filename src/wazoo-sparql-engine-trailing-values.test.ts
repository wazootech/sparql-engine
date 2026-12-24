import { DataFactory } from "@/term/mod.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { rejected } from "../test/thrown.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

// SPARQL 1.1 §18.2.4: a trailing VALUES is joined after grouping, aggregates
// and HAVING, and before the SELECT expressions, ORDER BY, DISTINCT and LIMIT.

const { namedNode, literal, quad } = DataFactory;
const node = (name: string) => namedNode(`http://e/${name}`);
const integer = namedNode("http://www.w3.org/2001/XMLSchema#integer");

/** run evaluates a query over five triples; `name=value` pairs join each row. */
async function run(query: string): Promise<string[] | boolean> {
  const store = new MemoryStore();
  for (const [s, p, o] of ["a p 1", "a p 5", "b p 2", "c p 3", "a q 4"].map(
    (line) => line.split(" "),
  )) {
    store.addQuad(quad(node(s), node(p), literal(o, integer)));
  }
  const result = await new WazooSparqlEngine({ store }).execute({
    query: `PREFIX : <http://e/> ${query}`,
  });
  const short = (value: string) => value.replace("http://e/", ":");
  if (result.kind === "ask") return result.data.boolean;
  if (result.kind === "construct") {
    return result.data.quads.map((item) =>
      [item.subject, item.predicate, item.object]
        .map((term) => short(term.value))
        .join(" "),
    );
  }
  assert.equal(result.kind, "select");
  if (result.kind !== "select") return [];
  return result.data.results.bindings.map((row) =>
    Object.keys(row)
      .sort()
      .map((name) => `${name}=${short(String(row[name].value))}`)
      .join(" "),
  );
}

const cases: Array<[string, string, string[] | boolean]> = [
  [
    "a new variable is projected",
    "SELECT ?s ?v { ?s :p ?o } GROUP BY ?s VALUES ?v { 9 }",
    ["s=:a v=9", "s=:b v=9", "s=:c v=9"],
  ],
  [
    "several rows match one group",
    "SELECT ?s ?v { ?s :p ?o } GROUP BY ?s VALUES (?s ?v) { (:a 1) (:a 2) (:d 3) }",
    ["s=:a v=1", "s=:a v=2"],
  ],
  [
    "UNDEF matches every group and leaves its variable unbound",
    "SELECT ?s ?v { ?s :p ?o } GROUP BY ?s VALUES (?s ?v) { (UNDEF 1) (:b UNDEF) }",
    ["s=:a v=1", "s=:b v=1", "s=:b", "s=:c v=1"],
  ],
  [
    "a group key keeps the groups of its rows",
    "SELECT ?s (COUNT(*) AS ?c) { ?s ?p ?o } GROUP BY ?s VALUES ?s { :a :d }",
    ["c=3 s=:a"],
  ],
  [
    "duplicate rows repeat a group without changing its count",
    "SELECT ?s (COUNT(*) AS ?c) { ?s ?p ?o } GROUP BY ?s VALUES ?s { :a :a }",
    ["c=3 s=:a", "c=3 s=:a"],
  ],
  [
    "a group with an unbound key joins every row that binds it",
    "SELECT ?s ?z (COUNT(*) AS ?c) { ?s :p ?o OPTIONAL { ?s :q ?z } } GROUP BY ?s ?z VALUES ?z { 4 7 }",
    [
      "c=1 s=:b z=4",
      "c=1 s=:b z=7",
      "c=1 s=:c z=4",
      "c=1 s=:c z=7",
      "c=2 s=:a z=4",
    ],
  ],
  [
    "a key with the text of a row but another type does not join",
    "SELECT ?o { ?s :p ?o } GROUP BY ?o VALUES ?o { '1' 2 }",
    ["o=2"],
  ],
  [
    "UNDEF in one row keeps the groups that the other rows don't match",
    "SELECT ?s (COUNT(*) AS ?c) { ?s :p ?o } GROUP BY ?s HAVING (EXISTS { ?s :q ?z } || COUNT(*) = 1) VALUES (?s ?v) { (:a 1) (UNDEF 2) }",
    ["c=1 s=:b", "c=1 s=:c", "c=2 s=:a", "c=2 s=:a"],
  ],
  [
    "a group that HAVING can't evaluate is left out",
    "SELECT ?s { ?s :p ?o } GROUP BY ?s HAVING (?nope > 1) VALUES ?s { :a }",
    [],
  ],
  [
    "a triple term as group key joins an equal one",
    "SELECT (COUNT(*) AS ?c) { ?s ?p ?o BIND(TRIPLE(?s, ?p, ?o) AS ?t) } GROUP BY ?t VALUES ?t { <<( :a :q 4 )>> }",
    ["c=1"],
  ],
  [
    "the alias of a group key joins too",
    "SELECT ?k { ?s :p ?o } GROUP BY (?o > 2 AS ?k) VALUES ?k { true }",
    ["k=true"],
  ],
  [
    "an ungrouped WHERE variable gets the value of the row in every group",
    "SELECT ?s ?o (SUM(?o) AS ?t) { ?s :p ?o } GROUP BY ?s VALUES ?o { 1 }",
    ["o=1 s=:a t=6", "o=1 s=:b t=2", "o=1 s=:c t=3"],
  ],
  [
    "implicit grouping counts every solution, then joins",
    "SELECT ?s (COUNT(*) AS ?c) { ?s ?p ?o } VALUES ?s { :a :z }",
    ["c=5 s=:a", "c=5 s=:z"],
  ],
  [
    "an empty block removes the implicit group",
    "SELECT (COUNT(*) AS ?c) { ?s :p ?o } VALUES ?v { }",
    [],
  ],
  [
    "aggregates do not see the variables",
    "SELECT ?v (COUNT(?v) AS ?c) { ?s :p ?o } VALUES ?v { 1 2 }",
    ["c=0 v=1", "c=0 v=2"],
  ],
  [
    "HAVING does not see the variables",
    "SELECT ?s { ?s :p ?o } GROUP BY ?s HAVING (BOUND(?v)) VALUES ?v { 1 }",
    [],
  ],
  [
    "HAVING filters groups before the join",
    "SELECT ?s { ?s :p ?o } GROUP BY ?s HAVING (COUNT(*) > 1) VALUES ?o { 1 }",
    ["s=:a"],
  ],
  [
    "SELECT expressions see the variables",
    "SELECT ?s (SUM(?o) + ?v AS ?w) { ?s :p ?o } GROUP BY ?s VALUES (?s ?v) { (:a 10) (:a 20) (:b 1) }",
    ["s=:a w=16", "s=:a w=26", "s=:b w=3"],
  ],
  [
    "ORDER BY sees the variables",
    "SELECT ?s { ?s :p ?o } GROUP BY ?s ORDER BY DESC(?v * SUM(?o)) VALUES (?s ?v) { (:a 1) (:b 1) (:c 5) }",
    ["s=:c", "s=:a", "s=:b"],
  ],
  [
    "OFFSET and LIMIT come after the join",
    "SELECT ?s ?v { ?s :p ?o } GROUP BY ?s ORDER BY ?s ?v OFFSET 1 LIMIT 2 VALUES ?v { 2 1 }",
    ["s=:a v=2", "s=:b v=1"],
  ],
  [
    "DISTINCT comes after the join",
    "SELECT DISTINCT ?s { ?s :p ?o } GROUP BY ?s VALUES ?v { 1 2 }",
    ["s=:a", "s=:b", "s=:c"],
  ],
  [
    "CONSTRUCT uses the variables",
    "CONSTRUCT { ?s :rank ?r } { ?s :p ?o } GROUP BY ?s VALUES (?s ?r) { (:a 1) (:d 2) }",
    [":a :rank 1"],
  ],
  [
    "CONSTRUCT leaves an ungrouped variable unbound",
    "CONSTRUCT { ?s :o ?o } { ?s :p ?o } GROUP BY ?s VALUES ?r { 1 }",
    [],
  ],
  [
    "ASK joins on the group key",
    "ASK { ?s :p ?o } GROUP BY ?s VALUES ?s { :d }",
    false,
  ],
  [
    "ASK does not filter an ungrouped variable",
    "ASK { ?s :p ?o } GROUP BY ?s VALUES ?o { 77 }",
    true,
  ],
  [
    "DESCRIBE uses the variables",
    "DESCRIBE ?x { ?s :p ?o } GROUP BY ?s VALUES ?x { :b }",
    [":b :p 2"],
  ],
  [
    "a subquery joins its own VALUES after grouping",
    "SELECT ?s ?v ?c { ?s :q ?z { SELECT ?s ?v (COUNT(*) AS ?c) { ?s :p ?o } GROUP BY ?s VALUES (?v ?o) { (9 1) } } }",
    ["c=2 s=:a v=9"],
  ],
  [
    "a subquery in EXISTS joins its own VALUES after grouping",
    "SELECT ?s { ?s :p ?x FILTER EXISTS { SELECT ?s { ?s :p ?o } GROUP BY ?s HAVING (COUNT(*) > 1) VALUES ?o { 1 } } }",
    ["s=:a", "s=:a"],
  ],
  [
    "without grouping, VALUES still filters the solutions",
    "SELECT ?s ?o { ?s :p ?o } VALUES ?o { 1 2 }",
    ["o=1 s=:a", "o=2 s=:b"],
  ],
];

for (const [name, query, expected] of cases) {
  test(`trailing VALUES - ${name}`, async () => {
    const actual = await run(query);
    // Without ORDER BY, rows can come in any order.
    if (Array.isArray(actual) && !query.includes("ORDER BY")) {
      actual.sort();
      assert.deepEqual(actual, [...(expected as string[])].sort());
    } else {
      assert.deepEqual(actual, expected);
    }
  });
}

test("trailing VALUES - an aggregate is computed once per group", async () => {
  const rows = await run(
    "SELECT ?s (SAMPLE(CONCAT(STRUUID(), STR(?o))) AS ?u) { ?s :p ?o } GROUP BY ?s VALUES (?s ?v) { (:a 1) (:a 2) }",
  );
  assert.ok(typeof rows !== "boolean");
  assert.equal(rows.length, 2);
  assert.equal(rows[0], rows[1]);
});

const forbidden = [
  "SELECT ?s ?o { ?s :p ?o } GROUP BY ?s",
  "SELECT ?s ?o { ?s :p ?o } GROUP BY ?s VALUES ?v { 1 }",
  "SELECT ?s (?o + ?v AS ?x) { ?s :p ?o } GROUP BY ?s VALUES ?v { 1 }",
  "SELECT ?o (COUNT(*) AS ?c) { ?s :p ?o } VALUES ?v { 1 }",
  "SELECT ?s (COUNT(*) AS ?v) { ?s :p ?o } GROUP BY ?s VALUES ?v { 1 }",
  // The VALUES of a subquery are not the outer query's.
  "SELECT ?s ?v { { SELECT ?s ?v { ?s :p ?o } VALUES ?v { 1 } } } GROUP BY ?s",
];

for (const query of forbidden) {
  test(`trailing VALUES - still rejected: ${query}`, async () => {
    await rejected(() => run(query));
  });
}
