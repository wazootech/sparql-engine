import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Which variables an EXISTS pattern sees: the outer solution's at every depth,
 * but never what a sibling of a nested group binds. Every group starts from the
 * outer solution, as in the SPARQL 1.2 draft (§18.3.2.7). Oxigraph gives the
 * same rows for every case here, and so does Comunica except where a case says
 * otherwise.
 */

const PREFIX = "PREFIX : <http://e/> ";

const DATA =
  "INSERT DATA { :a :v 1 . :b :v 2 . :c :v 3 . :a :p :b . :b :p :c . " +
  ":c :q :a . :b :q :b . :a :w :g1 . :b :w :nog . GRAPH :g1 { :a :v 1 . :b :p :a } GRAPH :g2 { :b :v 2 } }";

/** Case is an EXISTS body and the ?x of :a, :b and :c for which it holds. */
interface Case {
  name: string;
  body: string;
  holds: string;
}

/** testCases checks EXISTS and NOT EXISTS, which split the three rows. */
function testCases(group: string, cases: Case[]): void {
  for (const { name, body, holds } of cases) {
    test(`EXISTS scoping - ${group}: ${name}`, async () => {
      const engine = new WazooSparqlEngine({ store: new MemoryStore() });
      await engine.execute({ query: PREFIX + DATA });
      const rest = [..."abc"].filter((row) => !holds.includes(row)).join("");
      assert.equal(await matching(engine, `EXISTS { ${body} }`), holds);
      assert.equal(await matching(engine, `NOT EXISTS { ${body} }`), rest);
    });
  }
}

async function matching(
  engine: WazooSparqlEngine,
  condition: string,
): Promise<string> {
  const query = `${PREFIX}SELECT ?x { ?x :v ?v FILTER ${condition} }`;
  const result = await engine.execute({ query });
  assert.ok(result.kind === "select");
  return result.data.results.bindings
    .map((row) => String(row["x"].value).replace("http://e/", ""))
    .sort()
    .join("");
}

testCases("UNION", [
  {
    name: "a branch's FILTER sees an outer variable (#399)",
    body: "{ ?y :v ?w FILTER(?w > ?v) } UNION { ?x :none ?z }",
    holds: "ab",
  },
  {
    name: "a branch's FILTER does not see a sibling's variable",
    body: "?x :p ?y { ?k :v ?w FILTER(?y = :b) } UNION { ?k :none ?w }",
    holds: "",
  },
  {
    name: "an OPTIONAL in a branch matches the outer term only",
    body: "{ ?y :v ?w OPTIONAL { ?x :q ?z } FILTER(!BOUND(?z)) } UNION { ?x :none ?z }",
    holds: "a",
  },
  {
    name: "a nested NOT EXISTS in a branch sees both solutions",
    body: "{ ?y :v ?w FILTER NOT EXISTS { ?x :p ?y } FILTER(?w > ?v) } UNION { ?x :none ?z }",
    holds: "a",
  },
]);

const LATER = "?y :v ?w . ?x :p ?y .";
testCases("FILTER position", [
  { name: "first (#400)", body: `FILTER(?w = 3) ${LATER}`, holds: "b" },
  {
    name: "middle",
    body: "?y :v ?w . FILTER(?w = 3 && BOUND(?u)) { ?x :p ?u }",
    holds: "ab",
  },
  { name: "last", body: `${LATER} FILTER(?w = 3)`, holds: "b" },
  {
    name: "a nested NOT EXISTS first (#400)",
    body: `FILTER NOT EXISTS { ?y :q :b } ${LATER}`,
    holds: "b",
  },
  {
    name: "a BOUND waits for its variable",
    body: `FILTER(!BOUND(?w)) ${LATER}`,
    holds: "",
  },
  {
    name: "a COALESCE waits for its variable",
    body: `FILTER(COALESCE(?w, 3) = 3) ${LATER}`,
    holds: "b",
  },
  {
    name: "an IF waits for the variables of both results",
    body: `FILTER(IF(?x = :a, ?w = 2, ?w = 1)) ${LATER}`,
    holds: "a",
  },
  {
    // Comunica gives no rows.
    name: "it waits for a variable that an OPTIONAL leaves unbound",
    body: "?y :v ?w OPTIONAL { ?y :q ?z } FILTER(?z = :b) ?y :p ?z",
    holds: "abc",
  },
  {
    name: "first inside a nested group",
    body: "{ FILTER(?w > ?v) ?y :v ?w }",
    holds: "ab",
  },
]);

testCases("nested group", [
  {
    name: "its FILTER sees an outer variable",
    body: "{ ?y :v ?w FILTER(?x = :b) }",
    holds: "b",
  },
  {
    name: "its FILTER does not see a sibling's variable",
    body: "?x :p ?y { ?k :v ?w FILTER(?y = :b) }",
    holds: "",
  },
  {
    name: "its FILTER sees a variable that both groups bind",
    body: "?x :p ?y { ?y :v ?w FILTER(?y = :b) }",
    holds: "a",
  },
  {
    name: "its BIND sees an outer variable",
    body: "{ BIND(?v AS ?n) } FILTER(?n = 1)",
    holds: "a",
  },
  {
    name: "its BIND does not see a sibling's variable",
    body: "?x :p ?y { BIND(?y AS ?n) } FILTER(BOUND(?n))",
    holds: "",
  },
  {
    name: "its VALUES joins an outer variable",
    body: "{ VALUES ?k { 1 2 } FILTER(?k = ?v) }",
    holds: "ab",
  },
  {
    name: "an OPTIONAL VALUES in it keeps rows that do not match",
    body: "{ ?y :p ?z OPTIONAL { VALUES (?x ?m) { (:b 1) } } FILTER(!BOUND(?m)) }",
    holds: "ac",
  },
]);

testCases("OPTIONAL", [
  {
    name: "a group in it sees an outer variable",
    body: "?x :p ?y OPTIONAL { { ?k :v ?w FILTER(?x = :a) } } FILTER(BOUND(?w))",
    holds: "a",
  },
  {
    name: "a group in it does not see a sibling's variable",
    body: "?x :p ?y OPTIONAL { { ?k :v ?w FILTER(?y = :b) } } FILTER(BOUND(?w))",
    holds: "",
  },
  {
    name: "its own FILTER sees outer and left variables in a nested group",
    body: "{ ?y :v ?w OPTIONAL { ?y :p ?z FILTER(?w > ?v) } FILTER(BOUND(?z)) }",
    holds: "a",
  },
]);

testCases("MINUS", [
  {
    name: "its FILTER sees an outer variable",
    body: "?y :v ?w MINUS { ?y :v ?z FILTER(?z > ?v) } FILTER(?w = 3)",
    holds: "c",
  },
  {
    name: "its FILTER does not see a left variable",
    body: "?y :v ?w MINUS { ?y :v ?z FILTER(?w > 0) }",
    holds: "abc",
  },
  // Both sides hold the outer solution, so they always share a variable. The
  // draft says so, and https://github.com/w3c/sparql-query/issues/441 asks
  // whether it should. Comunica compares only what the two sides bind.
  {
    name: "both sides hold the outer variables that they match",
    body: "?x :p ?z MINUS { OPTIONAL { ?x :q ?k } }",
    holds: "",
  },
  {
    name: "both sides hold the outer variables in a nested group",
    body: "?x :v ?w { ?y :p ?z MINUS { ?x :q ?k } }",
    holds: "a",
  },
  {
    name: "with nothing before it, it removes the outer solution",
    body: "MINUS { ?x :q ?x }",
    holds: "ac",
  },
  {
    name: "with nothing before it in a nested group, it does the same",
    body: "{ MINUS { ?x :q ?x } } OPTIONAL {}",
    holds: "ac",
  },
  {
    name: "with nothing before it in a UNION branch, it does the same",
    body: "{ MINUS { ?x :q ?x } } UNION { ?x :none ?y }",
    holds: "ac",
  },
  {
    name: "both sides hold the outer variables that neither matches",
    body: "?y :v ?w MINUS { ?s :q ?t }",
    holds: "",
  },
]);

testCases("GRAPH", [
  {
    name: "its FILTER sees an outer variable",
    body: "GRAPH :g1 { ?k :v ?w FILTER(?x = :b) }",
    holds: "b",
  },
  {
    name: "its FILTER does not see a sibling's variable",
    body: "?x :p ?y GRAPH :g1 { ?k :v ?w FILTER(?y = :b) }",
    holds: "",
  },
  {
    name: "an outer variable reaches a UNION in GRAPH ?g",
    body: "GRAPH ?g { { ?k :v ?w FILTER(?w > ?v) } UNION { ?x :p ?w } }",
    holds: "ab",
  },
  {
    name: "an outer variable that names no graph has no solution",
    body: "{ ?x :w ?g GRAPH ?g { OPTIONAL { ?s :v ?o } } } UNION { ?x :none ?g }",
    holds: "a",
  },
  {
    name: "a sibling's variable that names no graph has no solution",
    body: "?x :w ?g { GRAPH ?g { OPTIONAL { ?s :v ?o } } }",
    holds: "a",
  },
]);

testCases("subquery", [
  {
    name: "a projected variable is the outer one",
    body: "{ SELECT ?x { ?x :v ?w } ORDER BY ?w LIMIT 1 }",
    holds: "abc",
  },
  {
    name: "a FILTER sees a projected outer variable",
    body: "{ SELECT ?x { ?y :v ?w FILTER(?x = :a) } }",
    holds: "a",
  },
  {
    // Comunica gives no rows.
    name: "a SELECT expression sees a projected outer variable",
    body: "{ SELECT ?v (MAX(?w > ?v) AS ?m) { ?y :v ?w } GROUP BY ?v } FILTER(?m)",
    holds: "ab",
  },
  {
    name: "a HAVING sees a projected outer variable",
    body: "{ SELECT ?v { ?y :v ?w } GROUP BY ?v HAVING(MAX(?w) > ?v) }",
    holds: "ab",
  },
  {
    name: "a projected variable can be selected again under another name",
    body: "{ SELECT ?x (?x AS ?n) { ?z :q ?w } } FILTER(?n = :a)",
    holds: "a",
  },
  {
    name: "an EXISTS in HAVING sees a projected outer variable",
    body: "{ SELECT ?x { ?z :q ?w } GROUP BY ?x HAVING(EXISTS { ?t :q ?x }) }",
    holds: "ab",
  },
  {
    name: "a HAVING sees it before a trailing VALUES joins",
    body: "{ SELECT ?x (COUNT(*) AS ?n) { ?z :q ?w } GROUP BY ?x HAVING(?x != :a) VALUES ?x { :a :b } }",
    holds: "b",
  },
  {
    name: "an ORDER BY with LIMIT sees a projected outer variable",
    body: "{ SELECT ?v ?y { ?y :v ?w } ORDER BY DESC(?w = ?v) LIMIT 1 } FILTER(?y = ?x)",
    holds: "abc",
  },
  {
    // Comunica gives every row.
    name: "an expression named after an outer variable is compared with it",
    body: "{ SELECT (?w + 1 AS ?v) { ?y :v ?w } }",
    holds: "bc",
  },
  {
    // Our choice, like Oxigraph's. The draft and Comunica show it here too.
    name: "a FILTER does not see an outer variable that is not projected",
    body: "{ SELECT ?y { ?y :v ?w FILTER(?w > ?v) } }",
    holds: "",
  },
]);

// A nested group looks its matches up from the solutions before it. These would
// change if that showed the group what a sibling binds, or repeated a row.
testCases("nested group after a sibling", [
  {
    name: "solutions with the same terms do not repeat its rows",
    body: "{ SELECT (COUNT(*) AS ?n) { ?t :v ?m . ?k :p :b { ?k :v ?w BIND(1 AS ?i) } } } FILTER(?n = 3)",
    holds: "abc",
  },
  {
    name: "a BIND before its joins does not see a sibling's variable",
    body: "?x :p ?y { BIND(BOUND(?y) AS ?k) ?y :v ?w } FILTER(!?k)",
    holds: "ab",
  },
  {
    name: "a variable that one UNION branch binds is unbound in the other",
    body: "?x :p ?y { { ?y :none ?m } UNION { ?t :v ?m } BIND(BOUND(?y) AS ?k) } FILTER(!?k)",
    holds: "ab",
  },
  {
    name: "a variable that is UNDEF in VALUES is unbound",
    body: "?x :p ?y { VALUES (?y ?m) { (UNDEF 1) } BIND(BOUND(?y) AS ?k) } FILTER(!?k)",
    holds: "ab",
  },
  {
    name: "a variable that only its OPTIONAL binds is unbound without a match",
    body: "?x :p ?y { ?t :v ?m OPTIONAL { ?y :none ?t } BIND(BOUND(?y) AS ?k) } FILTER(!?k)",
    holds: "ab",
  },
]);
