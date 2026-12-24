import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { MemoryTransaction } from "@/store/memory-transaction.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * What EXISTS reads from a store that has only match(), like D1 and SQLite
 * (issue #412). Every read is listed, so a wider or repeated one fails here.
 */

const PREFIX =
  "PREFIX : <http://e/> " +
  "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> ";
const DATA = `:a :name "A" ; :p 1 ; :q :b . :b :name "B" ; :q :c . :c :s :d .
  :r rdf:reifies <<( :a :p 1 )>> .
  GRAPH :g { :a :name "G" ; :p 2 . :c :s :d } GRAPH :h { :b :p 3 }`;
const WHOLE = "? ? ? ?";
const NAME_OF_A = ":a :name ? default";

const short = (term: RdfTerm | null | undefined): string => {
  if (!term) return "?";
  if (term.termType === "DefaultGraph") return "default";
  return term.value.replace(/^http.*(\/|#)/, ":");
};

/** counted wraps a new store so that its only read method lists its calls. */
async function counted(version?: number, data = DATA) {
  const inner = new MemoryStore();
  const setup = new WazooSparqlEngine({ store: inner });
  await setup.execute({ query: `${PREFIX}INSERT DATA { ${data} }` });
  const reads: string[] = [];
  const store = {
    version,
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      reads.push([0, 1, 2, 3].map((index) => short(terms[index])).join(" "));
      return inner.match(...terms);
    },
  };
  const engine = new WazooSparqlEngine({
    store: store as unknown as RdfStore,
    createTransaction: () => {
      const changes = new MemoryTransaction(inner);
      return {
        add: (item) => changes.add(item),
        delete: (item) => changes.delete(item),
        commit: () => Promise.resolve(changes.commit()),
        rollback: () => {},
      };
    },
  });
  return { engine, inner, reads, store };
}

async function rowCount(engine: WazooSparqlEngine, query: string) {
  const result = await engine.execute({ query: PREFIX + query });
  assert.ok(result.kind === "select");
  return result.data.results.bindings.length;
}

/** A query's name, text, number of rows and reads. */
type ReadCase = [name: string, query: string, rows: number, reads: string[]];

/** inside puts a pattern in the EXISTS of a query that reads one name. */
const inside = (pattern: string) =>
  `SELECT * { :a :name ?n FILTER EXISTS { ${pattern} } }`;

/** holds is a case whose EXISTS is true and makes these reads. */
const holds = (pattern: string, ...reads: string[]): ReadCase => [
  pattern,
  inside(pattern),
  1,
  [NAME_OF_A, ...reads],
];

const cases: ReadCase[] = [
  holds(":a :p ?v", ":a :p ? default"),
  holds("?x :p 1 . ?x :q :b", ...at("? :p 1", "? :q :b")),
  [
    "NOT EXISTS with no match",
    "SELECT * { :a :name ?n FILTER NOT EXISTS { :a :gone ?k } }",
    1,
    [NAME_OF_A, ":a :gone ? default"],
  ],
  [
    "an outer variable reads what a join would",
    "SELECT * { ?x :name ?n FILTER EXISTS { ?x :p ?v } }",
    1,
    ["? :name ? default", "? :p ? default"],
  ],
  holds("{ :a :none ?v } UNION { :a :p ?v }", ...at(":a :none ?", ":a :p ?")),
  // Both sides of MINUS hold the outer ?n, so a match removes the row.
  [
    "MINUS with a match",
    inside("OPTIONAL { :a :p ?v } MINUS { ?x :s ?y }"),
    0,
    [NAME_OF_A, ...at("? ? ?")],
  ],
  holds("OPTIONAL { :a :p ?v } MINUS { ?x :gone ?y }", ...at("? ? ?")),
  holds("?x :q ?y FILTER NOT EXISTS { ?y :p 1 }", ...at("? ? ?")),
  holds("GRAPH :g { ?x :p ?v }", "? :p ? :g"),
  holds("GRAPH ?g { ?x :p ?v }", "? :p ? ?"),
  holds("VALUES ?v { 1 }"),
  // A pattern that another one covers needs no read.
  holds("?x :p ?v . :a :p ?w . ?y :p 1", "? :p ? default"),
  // Two reads that both hold `:a :p 1` give it once.
  holds(
    "{ SELECT (COUNT(*) AS ?n1) { ?x :p 1 . :a ?q 1 } } FILTER(?n1 = 1)",
    ...at("? :p 1", ":a ? 1"),
  ),
  holds(
    "{ SELECT ?x { ?x :q ?y } GROUP BY ?x HAVING (EXISTS { ?x :p 1 }) }",
    ...at("? ? ?"),
  ),
  // A scan with neither a subject nor an object is read with all the others, as
  // the graph they share or else the dataset.
  holds("?x :p ?y . :a ?q ?z", ...at("? ? ?")),
  holds("?x :p ?y . ?x :q ?z", ...at("? ? ?")),
  holds("?x :p ?y ; :q ?z ; :name ?n . :a :p 1 . ?u :s :d", ...at("? ? ?")),
  holds("GRAPH :g { ?x :p ?y . ?x :name ?z }", "? ? ? :g"),
  holds("GRAPH ?g { ?x :p ?y . ?x :name ?z }", WHOLE),
  holds("?x :p ?y . GRAPH :g { ?a :s ?b }", WHOLE),
  holds("?x :p ?y . GRAPH :g { :a :p ?b }", WHOLE),
  holds(":a (:p|:q)+ :c", ...at("? ? ?")),
  [
    "three separate NOT EXISTS",
    `SELECT * { :a :name ?n FILTER NOT EXISTS { ?n :p ?v }
      FILTER NOT EXISTS { ?n :q ?v } FILTER NOT EXISTS { ?n :s ?v } }`,
    1,
    [NAME_OF_A, "? ? ? default"],
  ],
  [
    "EXISTS in nested groups",
    `SELECT * { :a :name ?n { FILTER EXISTS { ?x :p ?v } }
      { { FILTER EXISTS { ?x :q ?v } } } { SELECT * { FILTER EXISTS { ?x :s ?v } } } }`,
    1,
    [NAME_OF_A, "? ? ? default"],
  ],
  [
    "one EXISTS in WHERE and another in ORDER BY",
    `SELECT * { :a :name ?n FILTER EXISTS { ?x :q ?v } }
      ORDER BY (EXISTS { ?x :s ?v })`,
    1,
    [NAME_OF_A, "? ? ? default"],
  ],
  [
    "a different EXISTS in WHERE, projection and ORDER BY",
    `SELECT (EXISTS { ?x :p ?v } AS ?e) { :a :name ?n FILTER EXISTS { ?x :q ?v } }
      ORDER BY (EXISTS { ?x :s ?v })`,
    1,
    [NAME_OF_A, "? ? ? default"],
  ],
  holds("?r rdf:reifies <<( ?s :p ?o )>>", ...at("? :reifies ?")),
  holds("?r ?p <<( ?s :p ?o )>>", ...at("? ? ?")),
  // Paths read each step, narrowed by the fixed end next to it.
  holds(":a :q+ :c", ...at("? :q ?")),
  holds(":a :q/:q :c", ...at(":a :q ?", "? :q :c")),
  holds(":c ^:q :b", ...at(":b :q :c")),
  holds(":c :none* :c", ...at("? :none ?")),
  holds(":c !(:p|^:q) ?x", ...at(":c ? ?", "? ? :c")),
  // `:c` is in the graph, which only its :s triple shows.
  holds(":c :none?/:none? :c", ...at(":c ? ?", "? ? :c")),
  holds(":c :none?/:none?/:none? :c", ...at("? ? ?")),
  // These need every node, or which graphs exist.
  holds("?x :none* ?y", ...at("? ? ?")),
  holds("?x ?y ?z", ...at("? ? ?")),
  holds("GRAPH ?g {}", WHOLE),
  holds("GRAPH ?g { OPTIONAL { ?x :none ?y } }", WHOLE),
  holds("GRAPH ?g { :z :none* ?y }", WHOLE),
  holds("GRAPH ?g { { ?x :none ?y } UNION {} }", WHOLE),
  holds("GRAPH ?g { { SELECT (COUNT(*) AS ?c) { ?x :none ?y } } }", WHOLE),
  [
    "a subquery in GRAPH :g",
    "SELECT * { GRAPH :g { { SELECT ?n { :a :name ?n FILTER EXISTS { :a :p ?v } } } } }",
    1,
    [":a :name ? :g", ":a :p ? :g"],
  ],
  [
    // The other whole read lists the graphs, for GRAPH ?g itself.
    "a subquery in each GRAPH ?g",
    "SELECT * { GRAPH ?g { { SELECT (EXISTS { ?x :p 3 } AS ?e) { ?x :p ?v } } } }",
    2,
    [WHOLE, "? :p ? :g", "? :p ? :h", "? :p 3 ?"],
  ],
  [
    "the same EXISTS in WHERE, projection and ORDER BY",
    `SELECT (EXISTS { :a :p ?v } AS ?e) { :a :name ?n FILTER EXISTS { :a :p ?v } }
      ORDER BY (EXISTS { :a :p ?v })`,
    1,
    [NAME_OF_A, ":a :p ? default"],
  ],
  [
    "HAVING",
    "SELECT ?x { ?x :name ?n } GROUP BY ?x HAVING (EXISTS { ?x :p 1 })",
    1,
    ["? :name ? default", "? :p 1 default"],
  ],
  [
    // FROM copies its graphs first, and EXISTS reads the copy.
    "FROM",
    "SELECT * FROM :g { :a :name ?n FILTER EXISTS { :a :p ?v } }",
    1,
    ["? ? ? :g"],
  ],
];

/** at adds the default graph to reads. */
function at(...reads: string[]): string[] {
  return reads.map((read) => `${read} default`);
}

for (const [name, query, rows, expected] of cases) {
  test(`EXISTS reads - ${name}`, async () => {
    const { engine, inner, reads } = await counted();
    assert.equal(await rowCount(engine, query), rows);
    assert.deepEqual(reads.sort(), [...expected].sort());
    const memory = new WazooSparqlEngine({ store: inner });
    assert.equal(await rowCount(memory, query), rows, "MemoryStore");
  });
}

test("EXISTS reads - a store without a version is read for every query", async () => {
  const { engine, inner, reads } = await counted();
  const query = inside(":a :new ?v");
  assert.equal(await rowCount(engine, query), 0);
  const memory = new WazooSparqlEngine({ store: inner });
  await memory.execute({ query: `${PREFIX}INSERT DATA { :a :new 1 }` });
  assert.equal(await rowCount(engine, query), 1);
  const once = [":a :new ? default", NAME_OF_A];
  assert.deepEqual(reads, [...once, ...once]);
});

test("EXISTS reads - a store with a version is read again when it changes", async () => {
  const { engine, reads, store } = await counted(1);
  const query = inside(":a :p ?v");
  const existsReads = () => reads.filter((read) => read !== NAME_OF_A);
  await rowCount(engine, query);
  await rowCount(engine, inside("?x :q ?y"));
  await rowCount(engine, query);
  assert.deepEqual(existsReads(), at(":a :p ?", "? :q ?"));
  store.version = 2;
  await rowCount(engine, query);
  assert.deepEqual(existsReads(), at(":a :p ?", "? :q ?", ":a :p ?"));
});

test("EXISTS reads - a store with a version is read whole at most once", async () => {
  const { engine, reads } = await counted(1);
  for (const name of [":p", ":q", ":s", ":none"]) {
    await rowCount(engine, inside(`?x ${name} ?y`));
  }
  const existsReads = reads.filter((read) => read !== NAME_OF_A);
  assert.deepEqual(existsReads, ["? :p ? default", WHOLE]);
});

test("EXISTS reads - GRAPH ?g without named graphs runs no subquery", async () => {
  const { engine, reads } = await counted(undefined, ":a :p 1 ; :q 2");
  const subquery = "{ SELECT ?x (EXISTS { ?x :p ?y } AS ?e) { ?x :q ?t } }";
  for (const query of [
    `SELECT * { GRAPH ?g { ${subquery} } }`,
    `SELECT * { { OPTIONAL { GRAPH ?g { GRAPH :g { ${subquery} } } } } }`,
  ]) {
    await rowCount(engine, query);
    assert.deepEqual(reads.splice(0), [WHOLE]);
  }
});

test("EXISTS reads - concurrent queries keep what each one read", async () => {
  const { engine, reads } = await counted(1);
  const query = (graph: string) =>
    `SELECT * { { FILTER EXISTS { GRAPH ${graph} { ?x :p ?y } } }
      { FILTER EXISTS { GRAPH ${graph} { ?x :p ?z } } } }`;
  const graphs = [":g", ":h", ":none"];
  await Promise.all(graphs.map((graph) => rowCount(engine, query(graph))));
  await Promise.all(graphs.map((graph) => rowCount(engine, query(graph))));
  const once = graphs.map((graph) => `? :p ? ${graph}`);
  assert.deepEqual(reads.sort(), once.sort());
});

test("EXISTS reads - a slow read of an old version is not kept", async () => {
  const { engine, store } = await counted(1, ":a :old 1");
  const newer = await counted(2, ":a :new 1");
  const { match } = store;
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => {
    store.match = (...terms) => {
      const quads = match(...terms);
      resolve();
      const on = (event: string, listener: () => void) =>
        void released.then(() => quads.on(event, listener));
      return { on } as unknown as typeof quads;
    };
  });
  const query = "SELECT * { FILTER EXISTS { :a :old ?x } }";
  const first = rowCount(engine, query);
  await started;
  store.version = 2;
  store.match = newer.store.match;
  await rowCount(engine, "SELECT * { FILTER EXISTS { :zz :new ?x } }");
  release();
  assert.equal(await first, 1);
  assert.equal(await rowCount(engine, query), 0);
});

test("EXISTS reads - many scans run a few at a time", async () => {
  const { engine, reads, store } = await counted();
  const { match } = store;
  let running = 0;
  let most = 0;
  store.match = (...terms) => {
    most = Math.max(most, ++running);
    return match(...terms).on("end", () => running--);
  };
  const patterns = Array.from({ length: 50 }, (_, id) => `{ :s${id} :p ?v }`);
  const query = inside(`${patterns.join(" UNION ")} UNION { :a :p ?v }`);
  assert.equal(await rowCount(engine, query), 1);
  assert.equal(reads.length, 52);
  assert.equal(most, 4);
});

test("EXISTS reads - each operation of an update sees the ones before", async () => {
  const { engine, inner, reads } = await counted();
  await engine.execute({
    query: `${PREFIX}
      WITH :g INSERT { :a :new 1 } WHERE { FILTER EXISTS { :a :p ?v } } ;
      WITH :g INSERT { :a :done 1 } WHERE { FILTER EXISTS { :a :new ?v } } ;
      WITH :g INSERT { :a :wrong 1 } WHERE { FILTER NOT EXISTS { :a :new ?v } }`,
  });
  assert.deepEqual(reads, [":a :p ? :g", ":a :new ? :g", ":a :new ? :g"]);
  const written = inner
    .getQuads(null, null, null, null)
    .map((item) => short(item.predicate));
  assert.ok(written.includes(":done") && !written.includes(":wrong"));
});
