import assert from "node:assert/strict";
import { test } from "node:test";
import { Store as OxigraphStore } from "oxigraph";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const PREFIXES = `PREFIX : <http://e/>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> `;

const FACTS = `:a :knows :b . :a2 :knows :b . :b :knows :c .
  :b :name "B" . :c :name "C" . :loop :knows :loop .`;
const DATA = `${FACTS} GRAPH :g { ${FACTS} }`;

const PATHS = [
  ":knows/:name",
  ":knows/:knows",
  ":knows+",
  ":knows*",
  ":knows?",
  "(:knows|:name)",
  "^:knows",
  "!:name",
  "!^:name",
  "(^:knows/:knows)+",
];

/** Rows is a sorted multiset of solutions, each written as `name=value` pairs. */
type Rows = string[];

async function engineWith(data: string): Promise<WazooSparqlEngine> {
  const engine = new WazooSparqlEngine({ store: new MemoryStore() });
  await engine.execute({ query: `${PREFIXES} INSERT DATA { ${data} }` });
  return engine;
}

async function select(engine: WazooSparqlEngine, query: string): Promise<Rows> {
  const response = await engine.execute({ query: PREFIXES + query });
  assert.ok(response.kind === "select");
  return response.data.results.bindings
    .map((row) =>
      Object.keys(row)
        .sort()
        .map((name) => `${name}=${row[name]?.value}`)
        .join(" "),
    )
    .sort();
}

/** oxigraphSelect gives the same rows from an independent engine. */
function oxigraphSelect(data: string, query: string): Rows {
  const store = new OxigraphStore();
  store.update(`${PREFIXES} INSERT DATA { ${data} }`);
  const rows = store.query(PREFIXES + query) as Map<
    string,
    { value: string }
  >[];
  return rows
    .map((row) =>
      [...row.keys()]
        .sort()
        .map((name) => `${name}=${row.get(name)?.value}`)
        .join(" "),
    )
    .sort();
}

/** withVariable names each `[]` as a variable that the query does not select. */
function withVariable(pattern: string): string {
  let count = 0;
  return pattern.replaceAll("[]", () => `?unused${count++}`);
}

const places: Array<[string, (pattern: string) => string]> = [
  ["a group", (p) => `SELECT ?v { ${p} }`],
  ["a join", (p) => `SELECT ?v ?z { ?z :name ?n . ${p} }`],
  ["GRAPH", (p) => `SELECT ?v { GRAPH :g { ${p} } }`],
  ["GRAPH ?g", (p) => `SELECT ?v ?g { GRAPH ?g { ${p} } }`],
  ["OPTIONAL", (p) => `SELECT ?v ?z { ?z :name ?n OPTIONAL { ${p} } }`],
  ["EXISTS", (p) => `SELECT ?v { ?v :knows ?w FILTER EXISTS { ${p} } }`],
  [
    "NOT EXISTS",
    (p) => `SELECT ?v { ?v :knows|:name ?w FILTER NOT EXISTS { ${p} } }`,
  ],
  ["MINUS", (p) => `SELECT ?v { ?v :knows|:name ?w MINUS { ${p} } }`],
  ["a subquery", (p) => `SELECT ?v { { SELECT ?v { ${p} } } }`],
];

for (const [place, inPlace] of places) {
  test(`a blank node ends a path like a variable in ${place}`, async () => {
    const engine = await engineWith(DATA);
    for (const path of PATHS) {
      for (const pattern of [
        `[] ${path} ?v .`,
        `?v ${path} [] .`,
        `?v :knows ?o . [] ${path} [] .`,
      ]) {
        const query = inPlace(pattern);
        const rows = await select(engine, query);
        assert.deepEqual(
          rows,
          await select(engine, inPlace(withVariable(pattern))),
          query,
        );
        assert.deepEqual(rows, oxigraphSelect(DATA, query), query);
      }
    }
  });
}

test("a label joins a path with the patterns around it", async () => {
  const engine = await engineWith(DATA);
  const pairs = [
    [
      "_:x :knows ?y . _:x :knows/:name ?v",
      "?x :knows ?y . ?x :knows/:name ?v",
    ],
    ["?a :knows+ _:y . _:y :name+ ?v", "?a :knows+ ?h . ?h :name+ ?v"],
    ["_:x :knows+ _:x . ?v :name ?n", "?x :knows+ ?x . ?v :name ?n"],
    ["[ :knows/:name ?v ; :knows ?y ]", "?x :knows/:name ?v ; :knows ?y"],
    ["?a :knows [ :knows*/:name ?v ]", "?a :knows ?x . ?x :knows*/:name ?v"],
  ];
  for (const [blank, named] of pairs) {
    const rows = await select(engine, `SELECT ?a ?y ?v { ${blank} }`);
    assert.ok(rows.length > 0, blank);
    assert.deepEqual(
      rows,
      await select(engine, `SELECT ?a ?y ?v { ${named} }`),
      blank,
    );
  }
});

test("a zero-length path keeps a fixed end that the graph does not hold", async () => {
  const engine = await engineWith(DATA);
  assert.deepEqual(await select(engine, "SELECT * { [] :knows* :new }"), [""]);
  assert.deepEqual(await select(engine, "SELECT * { :new :knows? [] }"), [""]);
  assert.deepEqual(
    await select(engine, "SELECT * { [] (:knows*/:knows*) :new }"),
    [],
  );
});

test("SELECT * and DISTINCT leave out what a blank node matched", async () => {
  const engine = await engineWith(DATA);
  // :a and :a2 both know :b, so ?v is "B" for two values of the blank node.
  for (const pattern of ["[] :knows/:name ?v", "[ :knows [ :name ?v ] ]"]) {
    assert.deepEqual(await select(engine, `SELECT * { ${pattern} }`), [
      "v=B",
      "v=B",
      "v=C",
    ]);
    for (const query of [
      `SELECT DISTINCT * { ${pattern} }`,
      `SELECT REDUCED * { ${pattern} }`,
      `SELECT * { { SELECT DISTINCT * { ${pattern} } } }`,
    ]) {
      assert.deepEqual(await select(engine, query), ["v=B", "v=C"], query);
    }
    assert.deepEqual(
      await select(engine, `SELECT (COUNT(DISTINCT *) AS ?n) { ${pattern} }`),
      ["n=2"],
    );
  }
});

test("an update uses a path that ends at a blank node", async () => {
  const engine = await engineWith(DATA);
  await engine.execute({
    query: `${PREFIXES} INSERT { :hit :v ?v } WHERE { [] :knows/:name ?v }`,
  });
  assert.deepEqual(await select(engine, "SELECT ?v { :hit :v ?v }"), [
    "v=B",
    "v=C",
  ]);
  await engine.execute({
    query: `${PREFIXES} DELETE { :hit :v ?v } WHERE { :a :knows/:name ?v . ?v ^:name [] }`,
  });
  assert.deepEqual(await select(engine, "SELECT ?v { :hit :v ?v }"), ["v=C"]);
});

test("a path starts at a reified triple without a name (#431)", async () => {
  const data = `:r1 rdf:reifies <<( :s :p :o )>> ; :c 1 ; :sub :t ; :a :m .
    :r2 rdf:reifies <<( :s :p :o )>> ; :c 2 . :m :b :n . :q :to :r1 .`;
  const engine = await engineWith(data);
  const patterns = [
    "TRIPLE :a/:b ?u",
    "TRIPLE :a+ ?u",
    "TRIPLE (:a|:sub) ?u",
    "TRIPLE :sub? ?u",
    "TRIPLE :sub* ?u ; :c ?y",
    "?u :to/:sub* TRIPLE",
  ];
  for (const pattern of patterns) {
    const unnamed = `SELECT ?u ?y { ${pattern.replace("TRIPLE", "<< :s :p :o >>")} }`;
    const named = `SELECT ?u ?y { ${pattern.replace("TRIPLE", "<< :s :p :o ~ ?r >>")} }`;
    const rows = await select(engine, unnamed);
    assert.ok(rows.length > 0, unnamed);
    assert.deepEqual(rows, await select(engine, named), unnamed);
    assert.deepEqual(rows, oxigraphSelect(data, unnamed), unnamed);
  }
  assert.equal(
    (await select(engine, "SELECT * { << :s :p :o >> :sub* ?u ; :c ?y }"))
      .length,
    3,
  );
});

test("limits and an abort stop a path between two blank nodes", async () => {
  const engine = await engineWith(DATA);
  const query = `${PREFIXES} SELECT * { [] :knows* [] . [] :knows* [] }`;
  await assert.rejects(engine.execute({ query, maxRows: 5 }), {
    name: "SparqlLimitError",
  });
  const stop = new AbortController();
  stop.abort(new Error("stopped"));
  await assert.rejects(
    engine.execute({ query, signal: stop.signal }),
    /stopped/,
  );
});
