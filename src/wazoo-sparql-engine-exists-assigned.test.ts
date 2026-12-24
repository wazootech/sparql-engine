import { testCases } from "@/wazoo-sparql-engine-exists-test-helpers.ts";

/**
 * What a BIND onto a variable of the outer solution does inside EXISTS. Oxigraph
 * gives the same rows except where a comment says otherwise.
 */

// The draft leaves a BIND onto an outer variable undefined. Where the rows of a
// group are compared with those before it, so is what the BIND sets.
testCases("BIND onto an outer variable", [
  {
    name: "MINUS compares it with nothing before",
    body: "MINUS { BIND(:a AS ?x) }",
    holds: "bc",
  },
  {
    name: "MINUS compares it after a pattern",
    body: "?x :v ?k MINUS { ?s :w :nog BIND(:a AS ?x) }",
    holds: "bc",
  },
  {
    name: "MINUS compares one in a nested group",
    body: "?x :v ?k MINUS { ?s :w :nog { ?s :w :nog BIND(:a AS ?x) } }",
    holds: "bc",
  },
  {
    name: "MINUS compares one in GRAPH",
    body: "?x :v ?k MINUS { GRAPH :g1 { ?s :v 1 BIND(:a AS ?x) } }",
    holds: "bc",
  },
  {
    // The draft leaves this undefined. The OPTIONAL compares it, not the MINUS.
    name: "MINUS does not compare one in an OPTIONAL",
    body: "?x :v ?k MINUS { ?s :w :nog OPTIONAL { ?s :w :nog BIND(:a AS ?x) } }",
    holds: "",
  },
  {
    name: "a FILTER in the MINUS sees its value",
    body: "?x :v ?k MINUS { ?s :w :nog BIND(:a AS ?x) FILTER(?x != :b) }",
    holds: "bc",
  },
  {
    name: "its expression reads the outer term it replaces",
    body: "?x :v ?k MINUS { BIND(IF(?x = :a, :b, :a) AS ?x) }",
    holds: "abc",
  },
  {
    name: "one in an inner MINUS stays there",
    body: "?x :v ?k MINUS { ?x :v ?w MINUS { BIND(:a AS ?x) } }",
    holds: "a",
  },
  {
    name: "an inner MINUS hides nothing from the group around it",
    body: "MINUS { MINUS { BIND(1 AS ?v) } ?x :v ?v }",
    holds: "a",
  },
  {
    name: "OPTIONAL compares it",
    body: "?x :v ?k OPTIONAL { ?s :w :nog BIND(:a AS ?x) } FILTER(!BOUND(?s))",
    holds: "bc",
  },
  {
    name: "OPTIONAL in an OPTIONAL compares it",
    body: "?x :v ?k OPTIONAL { ?y :v 3 OPTIONAL { ?s :w :nog BIND(:a AS ?x) } } FILTER(!BOUND(?s))",
    holds: "bc",
  },
  {
    name: "a UNION branch compares it",
    body: "?x :v ?k { ?s :w :nog BIND(:a AS ?x) } UNION { ?x :none ?s }",
    holds: "a",
  },
  {
    name: "each UNION branch compares its own",
    body: "?x :v ?k { ?s :w :nog BIND(:a AS ?x) } UNION { BIND(:b AS ?x) }",
    holds: "ab",
  },
  {
    name: "it changes nothing directly in EXISTS",
    body: "?s :w :nog BIND(:a AS ?x)",
    holds: "abc",
  },
  {
    name: "it changes nothing in a nested group",
    body: "{ ?s :w :nog BIND(:a AS ?x) }",
    holds: "abc",
  },
]);

// BNODE("a") is one node in one solution, also when the group sets ?x.
const SAME_NODES =
  'BIND(BNODE("a") AS ?m) BIND(BNODE("a") AS ?n) FILTER(?m = ?n) BIND(:a AS ?x)';

testCases("BNODE beside a BIND onto an outer variable", [
  {
    // Oxigraph gives every row.
    name: "in a UNION branch",
    body: `{ ${SAME_NODES} } UNION { ?x :none ?m }`,
    holds: "a",
  },
  {
    name: "in OPTIONAL",
    body: `OPTIONAL { ${SAME_NODES} } FILTER(BOUND(?m))`,
    holds: "a",
  },
  {
    name: "in a subquery",
    body: `{ SELECT ?x { ${SAME_NODES} } }`,
    holds: "a",
  },
  {
    name: "in MINUS",
    body: `?x :v ?k MINUS { ${SAME_NODES} }`,
    holds: "bc",
  },
]);
