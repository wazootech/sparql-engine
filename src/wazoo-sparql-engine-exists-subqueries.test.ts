import { testCases } from "@/wazoo-sparql-engine-exists-test-helpers.ts";

/**
 * Which variables a subquery inside EXISTS sees: the outer solution's that it
 * projects and does not set itself. Oxigraph and Comunica give the same rows
 * except where a comment says otherwise.
 */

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

// A subquery that sets a variable with BIND does not see the outer one, but its
// rows are compared with it. Comunica gives every row unless a FILTER stops it.
testCases("BIND in a subquery", [
  {
    name: "a BIND onto a projected variable is compared with the outer one",
    body: "{ SELECT ?x { ?s :w :nog BIND(:a AS ?x) } }",
    holds: "a",
  },
  {
    name: "so is one that SELECT * projects",
    body: "{ SELECT * { ?s :w :nog BIND(:a AS ?x) } }",
    holds: "a",
  },
  {
    name: "so is one in a nested group",
    body: "{ SELECT ?x { ?s :w :nog { ?s :w :nog BIND(:a AS ?x) } } }",
    holds: "a",
  },
  {
    name: "so is one in a UNION branch",
    body: "{ SELECT ?x { { ?s :w :nog BIND(:a AS ?x) } UNION { ?x :q :b } } }",
    holds: "ab",
  },
  {
    name: "so is one in GRAPH",
    body: "{ SELECT ?x { GRAPH :g1 { ?s :v 1 BIND(:a AS ?x) } } }",
    holds: "a",
  },
  {
    // The draft leaves this undefined. The rest of the subquery sees the outer ?x.
    name: "one in OPTIONAL is compared there only",
    body: "{ SELECT ?x { ?s :w :nog OPTIONAL { ?s :w :nog BIND(:a AS ?x) } } }",
    holds: "abc",
  },
  {
    name: "one in MINUS removes only its own term",
    body: "{ SELECT ?x { ?x :v ?w MINUS { ?s :w :nog BIND(:a AS ?x) } } }",
    holds: "bc",
  },
  {
    name: "so is one in a nested subquery",
    body: "{ SELECT ?x { { SELECT ?x { ?s :w :nog BIND(:a AS ?x) } } } }",
    holds: "a",
  },
  {
    // Comunica gives every row here, as in the cases above.
    name: "one that a nested subquery hides changes nothing",
    body: "{ SELECT ?x { { SELECT ?s { ?s :w :nog BIND(:a AS ?x) } } FILTER(?x = :b) } }",
    holds: "b",
  },
  {
    name: "its expression sees another projected variable",
    body: "{ SELECT ?x ?v { ?s :w :nog BIND(IF(?v = 2, :b, :a) AS ?x) } }",
    holds: "ab",
  },
  {
    name: "a FILTER sees its value, not the outer term",
    body: "{ SELECT ?x { ?s :w :nog BIND(:a AS ?x) FILTER(?x != :b) } }",
    holds: "a",
  },
]);
