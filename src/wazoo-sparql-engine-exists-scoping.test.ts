import {
  holdsAlone,
  testCases,
} from "@/wazoo-sparql-engine-exists-test-helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Which variables an EXISTS pattern sees: the outer solution's at every depth,
 * but never what a sibling of a nested group binds. Every group starts from the
 * outer solution, as in the SPARQL 1.2 draft (§18.3.2.7). Oxigraph gives the
 * same rows for every case here, and so does Comunica except where a case says
 * otherwise.
 */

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
  // Both sides hold the outer solution, so they share a variable whenever it
  // binds one. The draft says so, and
  // https://github.com/w3c/sparql-query/issues/441 asks whether it should.
  // Comunica compares only what the two sides bind.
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

test("EXISTS scoping - MINUS: an empty outer solution shares no variable", async () => {
  const body = "?a :v ?b MINUS { ?c :q ?d }";
  assert.equal(await holdsAlone(body), true);
  assert.equal(await holdsAlone(`${body} FILTER(?b > 3)`), false);
});
