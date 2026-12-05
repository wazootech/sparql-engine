import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import type { WazooSparqlEngineOptions } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rejected } from "../test/thrown.ts";

const PREFIX = "PREFIX : <urn:> ";

/** Three :p triples, a chain of two :knows, and two named graphs of one. */
const DATA = `
  @prefix : <urn:> .
  :a :p 1 . :b :p 2 . :c :p 3 .
  :a :knows :b . :b :knows :c .
  :g1 { :x :q 1 . } :g2 { :y :q 2 . }
`;

/** CASES pairs each query with the rows it produces, counted by hand. */
const CASES: [name: string, query: string, rows: number][] = [
  ["one pattern", "SELECT * { ?s :p ?o }", 3],
  ["two disjoint patterns", "SELECT * { ?a :p ?b . ?c :p ?d }", 3 + 9],
  [
    "an aggregate over three patterns",
    "SELECT (COUNT(*) AS ?n) { ?a :p ?b . ?c :p ?d . ?e :p ?f }",
    3 + 9 + 27,
  ],
  ["a join on a variable", "SELECT * { ?s :p ?o . ?s :knows ?t }", 2 + 2],
  ["OPTIONAL", "SELECT * { ?s :p ?o OPTIONAL { ?x :knows ?y } }", 3 + 2 + 6],
  [
    "OPTIONAL whose FILTER drops every row",
    "SELECT * { ?s :p ?o OPTIONAL { ?x :knows ?y FILTER(false) } }",
    3 + 2 + 6,
  ],
  ["UNION", "SELECT * { { ?s :p ?o } UNION { ?s :knows ?o } }", 3 + 2 + 5],
  ["MINUS", "SELECT * { ?s :p ?o MINUS { ?s :knows ?t } }", 3 + 2],
  ["a nested group", "SELECT * { ?s :p ?o { ?x :p ?y } }", 3 + 3 + 9],
  ["EXISTS", "SELECT * { ?s :p ?o FILTER EXISTS { ?x :knows ?y } }", 3 + 6],
  [
    "EXISTS inside EXISTS",
    "SELECT * { ?s :p ?o FILTER EXISTS { ?x :knows ?y FILTER EXISTS { ?v :knows ?w } } }",
    3 + 3 * (2 + 4),
  ],
  [
    "a subquery inside EXISTS",
    "SELECT * { ?s :p ?o FILTER EXISTS { { SELECT ?x { ?x :knows ?y } } } }",
    3 + 3 * (2 + 2),
  ],
  [
    "EXISTS in the projection",
    "SELECT (EXISTS { ?x :knows ?y } AS ?e) { ?s :p ?o }",
    3 + 6,
  ],
  [
    "named graphs inside EXISTS",
    "SELECT * { ?s :p ?o FILTER EXISTS { GRAPH ?g { ?x :q ?y } } }",
    3 + 3 * (2 + 2),
  ],
  [
    "a subquery",
    "SELECT * { ?s :p ?o { SELECT ?x { ?x :p ?y } } }",
    3 + 3 + 3 + 9, // the subquery's rows join its own group, then the outer one
  ],
  ["a path with +", "SELECT * { :a :knows+ ?x }", 2 + 2],
  ["a path with *", "SELECT * { :a :knows* ?x }", 1 + 2 + 3],
  [
    "a sequence of alternatives",
    "SELECT * { :a (:knows|:knows)/(:knows|:knows) ?x }",
    2 + 4 + 4,
  ],
  [
    "a path of optional steps",
    "SELECT * { :c (:knows?|:knows?)/(:knows?|:knows?) ?x }",
    2 + 4 + 4,
  ],
  ["a negated path", "SELECT * { :a !:p ?x }", 1 + 1],
  ["a path from both ends", "SELECT * { ?x ^:knows ?y }", 2 + 2],
  [
    "a path inside EXISTS",
    "SELECT * { ?s :p ?o FILTER EXISTS { :a :knows+ ?x } }",
    3 + 3 * (2 + 2),
  ],
  ["VALUES", "SELECT * { ?s :p ?o VALUES ?v { 1 2 } }", 3 + 6],
  ["VALUES after the query", "SELECT * { ?s :p ?o } VALUES ?v { 1 2 }", 3 + 6],
  [
    "VALUES inside EXISTS",
    "SELECT * { ?s :p ?o FILTER EXISTS { VALUES ?v { 1 2 } } }",
    3 + 6,
  ],
  ["BIND", "SELECT * { ?s :p ?o BIND(?o + 1 AS ?n) }", 3 + 3],
  ["GRAPH", "SELECT * { GRAPH ?g { ?s :q ?o } }", 2 + 2 + 2],
  ["GROUP BY", "SELECT ?s (COUNT(*) AS ?n) { ?s :p ?o } GROUP BY ?s", 3],
  ["ORDER BY", "SELECT DISTINCT ?s { ?s :p ?o } ORDER BY DESC(?o) LIMIT 1", 3],
  ["ASK", "ASK { ?s :p ?o }", 3],
  ["CONSTRUCT", "CONSTRUCT { ?s :r ?o . ?s :t 1 } { ?s :p ?o }", 3 + 6],
  ["DESCRIBE", "DESCRIBE ?s { ?s :p ?o }", 3 + 5],
  ["FROM", "SELECT * FROM :g1 FROM :g2 { ?a :q ?b . ?c :q ?d }", 2 + 4],
];

function engineWith(
  options: Partial<WazooSparqlEngineOptions> = {},
): WazooSparqlEngine {
  const store = new MemoryStore(parseTurtleQuads(DATA));
  return new WazooSparqlEngine({ store, ...options });
}

/** limitReached runs a request that must stop at a limit of the given kind. */
async function limitReached(
  run: () => Promise<unknown>,
  kind: "rows" | "time",
): Promise<SparqlLimitError> {
  const error = await rejected(run, SparqlLimitError);
  assert.equal(error.kind, kind);
  return error;
}

for (const [name, text, rows] of CASES) {
  test(`maxRows - ${name} stops at its first row over the limit`, async () => {
    const query = PREFIX + text;
    const engine = engineWith();
    const unlimited = await engine.execute({ query });
    const limited = await engine.execute({ query, maxRows: rows });
    assert.equal(JSON.stringify(limited), JSON.stringify(unlimited));
    const error = await limitReached(
      () => engine.execute({ query, maxRows: rows - 1 }),
      "rows",
    );
    assert.equal(error.limit, rows - 1);
  });
}

test("maxRows - every join order counts the same rows", async () => {
  const query = `${PREFIX} SELECT * { ?a :p ?b . ?c :p ?d . ?e :p ?f }`;
  const nine = Array.from({ length: 9 }, (_, i) => `?s${i} :knows ?o${i}`);
  const estimator = { estimatorKind: "custom", estimateJoinCost: () => 1 };
  for (const options of [{}, { reorderPatterns: false }, { estimator }]) {
    const engine = engineWith(options);
    await engine.execute({ query, maxRows: 39 });
    await limitReached(() => engine.execute({ query, maxRows: 38 }), "rows");
    await limitReached(
      () =>
        engine.execute({
          query: `${PREFIX} SELECT * { ${nine.join(" . ")} }`,
          maxRows: 100,
        }),
      "rows",
    );
  }
});

test("maxRows - triple terms count in the pattern and in EXISTS", async () => {
  const store = new MemoryStore(
    parseTurtleQuads("@prefix : <urn:> . :a :b :c {| :d 1 |} {| :d 2 |} ."),
  );
  const engine = new WazooSparqlEngine({ store });
  const patterns = "?r rdf:reifies <<( ?s ?p ?o )>> . ?x ?y <<( ?t ?u ?v )>>";
  for (const [group, rows] of [
    [patterns, 2 + 4],
    [`?s :b ?o FILTER EXISTS { ${patterns} }`, 1 + 2 + 4],
  ] as const) {
    const query =
      "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> " +
      `${PREFIX} SELECT * { ${group} }`;
    await engine.execute({ query, maxRows: rows });
    await limitReached(
      () => engine.execute({ query, maxRows: rows - 1 }),
      "rows",
    );
  }
});

test("maxRows - SERVICE SILENT does not hide a limit", async () => {
  const query = `${PREFIX} SELECT * { SERVICE SILENT <urn:s> { ?a :p ?b . ?c :p ?d } }`;
  await limitReached(
    () => engineWith().execute({ query, maxRows: 11 }),
    "rows",
  );
});

test("maxRows - zero allows only a request that produces no row", async () => {
  const engine = engineWith();
  const ask = (query: string) => engine.execute({ query, maxRows: 0 });
  await ask("ASK { <urn:none> ?p ?o }");
  await limitReached(() => ask("ASK { ?s ?p ?o }"), "rows");
});

test("maxRows - a value that is not a limit is refused", async () => {
  for (const maxRows of [-1, Number.NaN]) {
    await rejected(
      () => engineWith().execute({ query: "ASK {}", maxRows }),
      RangeError,
      "maxRows",
    );
  }
});

test("SparqlLimitError - says which limit was reached", async () => {
  const error = await limitReached(
    () => engineWith().execute({ query: "ASK { ?s ?p ?o }", maxRows: 1 }),
    "rows",
  );
  assert.equal(error.name, "SparqlLimitError");
  assert.equal(error.errorKind, "sparql-limit");
  assert.equal(error.message, "SPARQL query exceeded the limit of 1 rows");
});

/** numbers is a store of `size` triples with nothing in common but :p. */
function numbers(size: number): MemoryStore {
  const lines = Array.from({ length: size }, (_, i) => `<urn:s${i}> :p ${i} .`);
  return new MemoryStore(
    parseTurtleQuads(`@prefix : <urn:> . ${lines.join(" ")}`),
  );
}

test("timeoutMs - stops a join", async () => {
  const engine = new WazooSparqlEngine({ store: numbers(70) });
  const error = await limitReached(
    () =>
      engine.execute({
        query: `${PREFIX} SELECT (COUNT(*) AS ?n) { ?a :p ?b . ?c :p ?d . ?e :p ?f }`,
        timeoutMs: 5,
      }),
    "time",
  );
  assert.equal(error.limit, 5);
  assert.equal(error.message, "SPARQL query timed out");
});

test("timeoutMs - stops a cross product that never yields, near its deadline", async () => {
  // Issue #202: 150 x 150 x 150 rows from patterns that share no variable,
  // which a synchronous store evaluates without giving a timer a turn.
  const engine = new WazooSparqlEngine({ store: numbers(150) });
  for (const projection of ["*", "(COUNT(*) AS ?n)"]) {
    const started = performance.now();
    await limitReached(
      () =>
        engine.execute({
          query: `${PREFIX} SELECT ${projection} { ?a :p ?b . ?c :p ?d . ?e :p ?f }`,
          timeoutMs: 25,
        }),
      "time",
    );
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `took ${Math.round(elapsed)} ms`);
  }
});

test("signal - stops a join that aborts it on the way", async () => {
  const controller = new AbortController();
  let calls = 0;
  const stop = () => {
    calls++;
    controller.abort(new Error("stop here"));
    return undefined;
  };
  const engine = new WazooSparqlEngine({
    store: numbers(100),
    functions: { "urn:stop": stop },
  });
  await rejected(
    () =>
      engine.execute({
        query: `${PREFIX} SELECT * { ?a :p ?b . ?c :p ?d FILTER(:stop()) }`,
        signal: controller.signal,
      }),
    Error,
    "stop here",
  );
  assert.ok(calls <= 4096, `stopped after ${calls} rows`);
});
