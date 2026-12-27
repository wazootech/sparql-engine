import assert from "node:assert/strict";
import { test } from "node:test";
import { Store as OxigraphStore } from "oxigraph";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const PREFIXES = "PREFIX : <http://e/> ";

const FACTS = `:w :a :v . :w2 :a :v . :v :b <<( :s :p :o )>> .
  :v :b <<( :s2 :p :o )>> . :v :b <<( :s :q :o )>> . :v :b :plain .
  :k :c :s . :k2 :c :s2 . :v :d <<( :s :p <<( :s :p :o )>> )>> .
  :v :e <<( :s :p :s )>> .`;
const DATA = `${FACTS} GRAPH :g { ${FACTS} :only :b <<( :s3 :p :o )>> }`;

/** Rows is a sorted multiset of solutions, each written as `name=value` pairs. */
type Rows = string[];

interface Value {
  value: string | Record<string, Value>;
  subject?: Value;
  predicate?: Value;
  object?: Value;
}

/** text writes a term of either engine: ours nests a triple term in `value`. */
function text(term: Value | undefined): string {
  const inner = typeof term?.value === "object" ? term.value : term;
  return inner?.subject === undefined
    ? String(term?.value)
    : `<<${[inner.subject, inner.predicate, inner.object].map((part) => text(part as Value)).join(" ")}>>`;
}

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
        .map((name) => `${name}=${text(row[name] as unknown as Value)}`)
        .join(" "),
    )
    .sort();
}

const oxigraph = new OxigraphStore();
oxigraph.update(`${PREFIXES} INSERT DATA { ${DATA} }`);

/** oxigraphSelect gives the same rows from an independent engine. */
function oxigraphSelect(query: string): Rows {
  const rows = oxigraph.query(PREFIXES + query) as Map<string, Value>[];
  return rows
    .map((row) =>
      [...row.keys()]
        .sort()
        .map((name) => `${name}=${text(row.get(name))}`)
        .join(" "),
    )
    .sort();
}

const PATHS = [
  ":a/:b",
  ":b+",
  ":b*",
  ":b?",
  "(:a|:b)",
  "!:a",
  "!^:a",
  "(:a/:b)?",
  ":a*/:b",
];

/** ENDS pairs a triple term with what a variable `?t` in its place must meet. */
const ENDS: Array<[string, string]> = [
  ["<<( ?s :p :o )>>", "PREDICATE(?t) = :p && OBJECT(?t) = :o"],
  ["<<( :s ?s :o )>>", "SUBJECT(?t) = :s && OBJECT(?t) = :o"],
  ["<<( :s :p ?s )>>", "SUBJECT(?t) = :s && PREDICATE(?t) = :p"],
  ["<<( [] :p :o )>>", "PREDICATE(?t) = :p && OBJECT(?t) = :o"],
];

const places: Array<[string, (pattern: string) => string]> = [
  ["a group", (p) => `SELECT ?x ?s { ${p} }`],
  ["a join", (p) => `SELECT ?x ?s ?k { ?k :c ?s . ${p} }`],
  ["GRAPH", (p) => `SELECT ?x ?s { GRAPH :g { ${p} } }`],
  ["GRAPH ?g", (p) => `SELECT ?x ?s ?g { GRAPH ?g { ${p} } }`],
  ["OPTIONAL", (p) => `SELECT ?x ?s ?k { ?k :c ?s OPTIONAL { ${p} } }`],
  ["EXISTS", (p) => `SELECT ?s ?k { ?k :c ?s FILTER EXISTS { ${p} } }`],
  ["NOT EXISTS", (p) => `SELECT ?s ?k { ?k :c ?s FILTER NOT EXISTS { ${p} } }`],
  ["MINUS", (p) => `SELECT ?s ?k { ?k :c ?s MINUS { ${p} } }`],
  ["a subquery", (p) => `SELECT ?x ?s { { SELECT ?x ?s { ${p} } } }`],
];

for (const [place, inPlace] of places) {
  test(`a path ends at a triple term with a variable in ${place}`, async () => {
    const engine = await engineWith(DATA);
    for (const path of PATHS) {
      for (const [end] of ENDS) {
        for (const pattern of [
          `?x ${path} ${end} .`,
          `:v ${path} ${end} .`,
          `${end} ^(${path}) ?x .`,
        ]) {
          const query = inPlace(pattern);
          assert.deepEqual(
            await select(engine, query),
            oxigraphSelect(query),
            query,
          );
        }
      }
    }
  });
}

test("it matches what a variable in its place would", async () => {
  const engine = await engineWith(DATA);
  for (const path of PATHS) {
    for (const [end, condition] of ENDS) {
      const rows = await select(engine, `SELECT ?x { ?x ${path} ${end} }`);
      // A triple term is never a subject, so an inverse step reaches none.
      assert.equal(rows.length > 0, path !== "!^:a", `${path} ${end}`);
      assert.deepEqual(
        rows,
        await select(
          engine,
          `SELECT ?x { ?x ${path} ?t FILTER(isTRIPLE(?t) && ${condition}) }`,
        ),
        `${path} ${end}`,
      );
    }
  }
});

test("a variable must have one value everywhere in the pattern", async () => {
  const engine = await engineWith(DATA);
  const cases: Array<[string, string[]]> = [
    [
      "?x :a/:e <<( ?s :p ?s )>>",
      ["s=http://e/s x=http://e/w", "s=http://e/s x=http://e/w2"],
    ],
    ["?x :a/:b <<( ?s :p ?s )>>", []],
    [
      "?x :a/:d <<( ?s ?p <<( ?s ?p ?o )>> )>> . :w :a ?v",
      ["w", "w2"].map(
        (x) =>
          `o=http://e/o p=http://e/p s=http://e/s v=http://e/v x=http://e/${x}`,
      ),
    ],
    ["?s :a/:b <<( ?s :p :o )>>", []],
    [":k :c ?s . :w :a/:b <<( ?s :p :o )>>", ["s=http://e/s"]],
  ];
  for (const [pattern, expected] of cases) {
    assert.deepEqual(await select(engine, `SELECT * { ${pattern} }`), expected);
  }
});

test("an update uses a path that ends at a triple term with a variable", async () => {
  const engine = await engineWith(DATA);
  await engine.execute({
    query: `${PREFIXES} DELETE { ?k :c ?s } INSERT { :hit :v ?s }
      WHERE { ?k :c ?s . :w :a/:b <<( ?s :q :o )>> }`,
  });
  assert.deepEqual(await select(engine, "SELECT ?v { :hit :v ?v }"), [
    "v=http://e/s",
  ]);
  assert.deepEqual(await select(engine, "SELECT ?k { ?k :c ?s }"), [
    "k=http://e/k2",
  ]);
});

test("explain estimates a join after a triple term with a variable", async () => {
  const engine = await engineWith(DATA);
  const { patterns } = await engine.explain({
    query: `${PREFIXES} SELECT * { ?x :a/:b <<( ?s :p :o )>> . ?k :c ?s }`,
  });
  // Two values of ?x for each of two values of ?s, which has one ?k each.
  assert.equal(patterns.at(-1)?.estimatedRows, 4);
});

test("limits count the rows that a triple term with a variable joins", async () => {
  const engine = await engineWith(DATA);
  const values = Array.from({ length: 50 }, (_, index) => index).join(" ");
  const query = `${PREFIXES} SELECT * { VALUES ?n { ${values} } ?x :a/:b <<( ?s :p :o )>> }`;
  const response = await engine.execute({ query, maxRows: 1000 });
  assert.ok(response.kind === "select");
  assert.equal(response.data.results.bindings.length, 200);
  // The values and the path alone stay under 150 rows; the join does not.
  await assert.rejects(engine.execute({ query, maxRows: 150 }), {
    name: "SparqlLimitError",
  });
});
