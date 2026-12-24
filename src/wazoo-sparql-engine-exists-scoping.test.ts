import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Which variables an EXISTS pattern sees: the outer solution's at every depth,
 * but never what a sibling of a nested group binds. Oxigraph and Comunica give
 * the same rows for every case here, except where a case says otherwise.
 */

const PREFIX = "PREFIX : <http://e/> ";

const DATA =
  "INSERT DATA { :a :v 1 . :b :v 2 . :c :v 3 . :a :p :b . :b :p :c . " +
  ":c :q :a . :b :q :b . GRAPH :g1 { :a :v 1 . :b :p :a } GRAPH :g2 { :b :v 2 } }";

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
    name: "a nested NOT EXISTS last",
    body: `${LATER} FILTER NOT EXISTS { ?y :q :b }`,
    holds: "b",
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
  {
    // Oxigraph removes :a too, and Comunica also keeps :b.
    name: "a variable that it does not bind removes nothing",
    body: "?x :p ?z MINUS { OPTIONAL { ?x :q ?k } }",
    holds: "a",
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
    // Comunica also puts the outer term into variables that are not projected.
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
