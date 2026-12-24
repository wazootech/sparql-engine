import * as oxigraph from "oxigraph";
import { DataFactory } from "@/term/public.ts";
import { MemoryStore as Store } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import process from "node:process";

/**
 * EXISTS surface cross-check: the wazoo engine must agree with Oxigraph on
 * EXISTS/NOT EXISTS evaluation. Covered families:
 *
 * - subqueries inside EXISTS/NOT EXISTS (FILTER EXISTS { SELECT ... })
 * - plain (non-subquery) FILTER EXISTS over the default graph
 * - EXISTS in the select-pipeline projection expression
 * - EXISTS over named graphs: GRAPH <g> (fixed) and GRAPH ?g (correlated)
 *
 * The EXISTS evaluator (src/evaluator/bgp-evaluator.ts) evaluates subqueries
 * over the graph-scoped candidate snapshot, then runs the shared select
 * pipeline (src/evaluator/select-pipeline.ts). The in-repo regression tests
 * assert wazoo semantics; this gate cross-validates them against an
 * independent SPARQL 1.1 engine — Oxigraph (Rust/WASM) — so a future change
 * that quietly breaks EXISTS evaluation fails CI even if the unit tests are
 * updated to match. Every case projects one variable; the comparison is over
 * the sorted set of projected values.
 *
 * This mirrors the earlier probe-driven validation (wazoo = Oxigraph on all
 * 9 cases, SPARQL 1.1 §18.2.4 non-correlation included) and keeps it
 * repeatable. Comunica's lite engine is deliberately not an oracle here: it
 * correlates subqueries with outer bindings (wrong per §18.2.4) and
 * duplicates rows, so it cannot gate this surface.
 *
 * Run with:  bun run test:exists-ref
 */

const BASE = "http://example.org/base";

/** Dataset shared by both engines, as Turtle (loaded by Oxigraph) and as
 * RDF/JS quads (built into the wazoo MemoryStore). */
const TURTLE = `
@prefix ex: <http://example.org/> .
ex:s ex:p ex:a .
ex:t ex:p ex:b .
ex:u ex:p ex:c .
ex:s ex:q "x" .
ex:t ex:q "y" .
ex:s ex:r ex:z .
ex:s ex:inG ex:g .
ex:t ex:inG ex:g .
ex:u ex:inG ex:g .
ex:g { ex:s ex:r ex:g1 . ex:t ex:r ex:g2 . }
ex:h { ex:x1 ex:other ex:x2 . }
`;

interface Case {
  name: string;
  query: string;
}

/** Projected-variable expected values are implied by the subquery semantics;
 * the gate compares wazoo vs Oxigraph, not against a hardcoded list. */
const CASES: Case[] = [
  {
    name: "basic",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT ?x WHERE { ?x <http://example.org/q> ?w } } }",
  },
  {
    name: "not-exists",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER NOT EXISTS { SELECT ?x WHERE { ?x <http://example.org/q> ?w . " +
      "?x <http://example.org/z> ?zz } } }",
  },
  {
    name: "aggregate-having",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT (COUNT(?x) AS ?c) WHERE { ?x <http://example.org/q> ?w } " +
      "HAVING (COUNT(?x) >= 2) } }",
  },
  {
    name: "distinct",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT DISTINCT ?x WHERE { ?x <http://example.org/q> ?w } } }",
  },
  {
    name: "projection-expr",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT (UCASE(?w) AS ?u) WHERE { ?x <http://example.org/q> ?w " +
      'FILTER (UCASE(?w) = "X") } } }',
  },
  {
    // SPARQL 1.1 §18.2.4: subqueries evaluate independently, so the inner
    // FILTER referencing the outer ?s is unbound and the EXISTS is false.
    name: "non-correlation",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT ?x WHERE { ?x <http://example.org/q> ?w . " +
      "FILTER(?x = ?s) } } }",
  },
  {
    name: "order-limit",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT ?x WHERE { ?x <http://example.org/q> ?w } " +
      "ORDER BY DESC(?w) LIMIT 1 } }",
  },
  {
    name: "union-in-subquery",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT ?x WHERE { { ?x <http://example.org/q> ?w } " +
      "UNION { ?x <http://example.org/p> ?w } } } }",
  },
  {
    name: "group-by",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT ?x (COUNT(?w) AS ?c) WHERE { ?x <http://example.org/q> ?w } " +
      "GROUP BY ?x } }",
  },
  {
    // NOT EXISTS nested inside an EXISTS subquery. The inner FILTER NOT
    // EXISTS correlates with the subquery's own ?x: ex:s has an r edge so it
    // is filtered out, ex:t survives. HAVING pins the surviving count to 1;
    // if a change stops evaluating the nested NOT EXISTS, the count becomes
    // 2, the EXISTS turns false, and every outer row diverges.
    name: "not-exists-inside-exists",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT (COUNT(?x) AS ?c) WHERE { " +
      "?x <http://example.org/q> ?w . " +
      "FILTER NOT EXISTS { ?x <http://example.org/r> ?z } } " +
      "HAVING (COUNT(?x) = 1) } }",
  },
  {
    // EXISTS nested inside an EXISTS subquery. The inner FILTER EXISTS
    // requires an r edge, so only ex:s survives (ex:t has none); HAVING pins
    // the count to 1. Treating the nested EXISTS as always true yields count
    // 2 and an empty EXISTS, failing every outer row.
    name: "nested-exists",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { SELECT (COUNT(?x) AS ?c) WHERE { " +
      "?x <http://example.org/q> ?w . " +
      "FILTER EXISTS { ?x <http://example.org/r> ?z } } " +
      "HAVING (COUNT(?x) = 1) } }",
  },
  {
    // EXISTS in the projection expression (select-pipeline hook): the flag
    // is true only for ex:s, which has an r edge. A change that stops
    // evaluating projection-position EXISTS drops or mis-flags rows.
    name: "projection-expr-exists",
    query:
      "SELECT ?s (EXISTS { ?s <http://example.org/r> ?o } AS ?flag) " +
      "WHERE { ?s <http://example.org/q> ?w }",
  },
  {
    // Plain (non-subquery) FILTER EXISTS over the default graph — the
    // sibling of the subquery form the other cases use. Only ex:s has an r
    // edge, so only it survives.
    name: "filter-exists-plain",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/q> ?w " +
      "FILTER EXISTS { ?s <http://example.org/r> ?z } }",
  },
  {
    // Fixed named graph with no r edges: the graph-scoped snapshot must not
    // leak default-graph quads (ex:s ex:r ex:z) into GRAPH <h>, so the
    // EXISTS is false and the result is empty. Leaking would return s, t, u.
    name: "named-graph-fixed",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/q> ?w " +
      "FILTER EXISTS { GRAPH <http://example.org/h> { " +
      "?x <http://example.org/r> ?z } } }",
  },
  {
    // Correlated GRAPH ?g: the graph scope follows the outer binding. s and
    // t have r edges in ex:g, so (s, g) and (t, g) pass; u does not. Leaking
    // into the default graph would admit only s (the sole default r edge).
    name: "named-graph-correlated",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/q> ?w " +
      ". ?s <http://example.org/inG> ?g " +
      "FILTER EXISTS { GRAPH ?g { ?s <http://example.org/r> ?z } } }",
  },
  {
    // A UNION branch sees the outer ?v, which only its FILTER uses (#399).
    name: "union-branch-outer-variable",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { { ?x <http://example.org/r> ?z " +
      "FILTER(?v = <http://example.org/a>) } " +
      "UNION { ?s <http://example.org/none> ?z } } }",
  },
  {
    // A FILTER written first still applies to its whole group (#400).
    name: "filter-before-its-pattern",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p> ?v " +
      "FILTER EXISTS { FILTER NOT EXISTS { ?x <http://example.org/r> ?z } " +
      '?x <http://example.org/q> ?w FILTER(?w = "y") } }',
  },
];

const { namedNode, literal, quad } = DataFactory;

function wazooStore(): Store {
  const store = new Store();
  const ex = (local: string) => namedNode(`http://example.org/${local}`);
  const add = (s: string, p: string, o: string) =>
    store.addQuad(quad(ex(s), ex(p), ex(o)));
  const addG = (s: string, p: string, o: string, g: string) =>
    store.addQuad(quad(ex(s), ex(p), ex(o), ex(g)));
  add("s", "p", "a");
  add("t", "p", "b");
  add("u", "p", "c");
  store.addQuad(quad(ex("s"), ex("q"), literal("x")));
  store.addQuad(quad(ex("t"), ex("q"), literal("y")));
  // ex:s has an r edge, ex:t does not — the nested EXISTS/NOT EXISTS cases
  // below rely on this to filter subquery rows, so a future change that
  // stops evaluating nested filters flips the HAVING count and diverges.
  store.addQuad(quad(ex("s"), ex("r"), ex("z")));
  // Named-graph data, mirroring the TURTLE GRAPH blocks: ex:g carries r
  // edges for s and t (the correlated GRAPH ?g probes), ex:h carries only
  // an unrelated triple (the fixed GRAPH <h> probe must see no r edge).
  add("s", "inG", "g");
  add("t", "inG", "g");
  add("u", "inG", "g");
  addG("s", "r", "g1", "g");
  addG("t", "r", "g2", "g");
  addG("x1", "other", "x2", "h");
  return store;
}

/** Wazoo: project a variable from the SELECT results, sorted. */
async function wazooProjected(
  query: string,
  variable: string,
): Promise<string[]> {
  const engine = new WazooSparqlEngine({ store: wazooStore() });
  const result = await engine.execute({ query });
  if (result.kind !== "select") {
    throw new Error(`expected select, got ${result.kind}`);
  }
  return result.data.results.bindings
    .map((b) => String((b[variable] as { value: string }).value))
    .sort();
}

/** Oxigraph: query a fresh store loaded from the shared Turtle text. */
function oxigraphProjected(query: string, variable: string): string[] {
  const store = new oxigraph.Store();
  // The TURTLE text carries TriG named-graph blocks; oxigraph's loader needs
  // the trig media type to parse them (text/turtle rejects the `{ }` form).
  store.load(TURTLE, { format: "application/trig", base_iri: BASE });
  // The wasm bindings read `media_type` (the TS types are stale and only
  // advertise `results_format`); without it the query returns raw terms.
  const rows = store.query(query, {
    media_type: "application/sparql-results+json",
  } as never) as ArrayLike<Map<string, { termType: string; value: string }>>;
  const out: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const term = rows[i].get(variable);
    if (term) out.push(term.value);
  }
  return out.sort();
}

let failures = 0;
console.log("case | wazoo | oxigraph | verdict");
console.log("-".repeat(72));
for (const c of CASES) {
  const wazoo = await wazooProjected(c.query, "s");
  const oxi = oxigraphProjected(c.query, "s");
  const pass = JSON.stringify(wazoo) === JSON.stringify(oxi);
  if (!pass) failures++;
  console.log(
    `${c.name} | [${wazoo.join(", ")}] | [${oxi.join(", ")}] | ` +
      `${pass ? "pass" : "DIVERGE"}`,
  );
}

console.log(`\n${CASES.length} EXISTS case(s) cross-checked.`);
if (failures > 0) {
  console.error(
    `\nCross-check FAILED: wazoo diverges from Oxigraph on ${failures} ` +
      `case(s). Fix the EXISTS evaluator or the select pipeline before ` +
      `touching the queries.\n`,
  );
  process.exit(1);
}
console.log(
  "\nCross-check passed: wazoo agrees with Oxigraph on every EXISTS case," +
    " including §18.2.4 non-correlation.",
);
