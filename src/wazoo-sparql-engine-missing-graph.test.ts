import { MemoryStore } from "@/store/memory-store.ts";
import { MemoryTransaction } from "@/store/memory-transaction.ts";
import { MemoryStream } from "@/store/quad-stream.ts";
import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * GRAPH <iri> has no solutions when the IRI names no graph of the dataset
 * (issue #402, SPARQL 1.1 §18.6), whatever the pattern inside it. The cases
 * marked "Oxigraph differs" follow the spec text instead; W3C
 * bindings/graph-from-named-3 agrees for VALUES.
 */

const PREFIX = "PREFIX : <http://e/> ";
const DATA = ":d :p 0 . GRAPH :g { :a :p 1 } GRAPH :h { :b :p 2 }";

async function loadedStore(): Promise<MemoryStore> {
  const store = new MemoryStore();
  await run(store, `INSERT DATA { ${DATA} }`);
  return store;
}

const run = (store: RdfStore, query: string) =>
  new WazooSparqlEngine({ store }).execute({ query: PREFIX + query });

/** rows renders each solution as its bound variables, in name order. */
async function rows(store: RdfStore, query: string): Promise<string[]> {
  const result = await run(store, query);
  assert.ok(result.kind === "select");
  return result.data.results.bindings
    .map((binding) =>
      Object.keys(binding)
        .sort()
        .map((name) => `${name}=${String(binding[name].value)}`)
        .join(" ")
        .replaceAll("http://e/", ":"),
    )
    .sort();
}

async function ask(store: RdfStore, pattern: string): Promise<boolean> {
  const result = await run(store, `ASK { ${pattern} }`);
  assert.ok(result.kind === "ask");
  return result.data.boolean;
}

/** Patterns that have solutions without a quad, and those in graph :g. */
const quadlessPatterns: [pattern: string, inG: string[]][] = [
  ["", [""]],
  ["FILTER(true)", [""]],
  ["BIND(3 AS ?x)", ["x=3"]],
  ["VALUES ?x { 3 }", ["x=3"]], // Oxigraph differs
  ["VALUES ?x { 3 } MINUS { ?x :p ?y }", ["x=3"]], // Oxigraph differs
  ["OPTIONAL { :a :p ?x }", ["x=1"]],
  ["OPTIONAL { :a :none ?x }", [""]],
  ["{} UNION { :a :p ?x }", ["", "x=1"]],
  [":z :none* ?x", ["x=:z"]],
  ["FILTER NOT EXISTS { :a :none ?x }", [""]],
  ["SELECT (1 AS ?x) {}", ["x=1"]],
  ["SELECT (COUNT(*) AS ?x) { ?s ?p ?o }", ["x=1"]], // Oxigraph differs
  ["SELECT (COUNT(*) AS ?x) { ?s :none ?o }", ["x=0"]], // Oxigraph differs
  ["GRAPH :h { :b :p ?x }", ["x=2"]], // Oxigraph differs
];

for (const [pattern, inG] of quadlessPatterns) {
  test(`GRAPH <iri> { ${pattern} } needs the graph to exist`, async () => {
    const store = await loadedStore();
    for (const source of [store, countingStore(store).store]) {
      const query = (graph: string) =>
        `SELECT * { GRAPH ${graph} { ${pattern} } }`;
      assert.deepEqual(await rows(source, query(":g")), inG);
      assert.deepEqual(await rows(source, query(":missing")), []);
      assert.deepEqual(
        await rows(source, `SELECT ?x { { ${query(":missing")} } }`),
        [],
      );
    }
    const exists = (graph: string) =>
      `EXISTS { GRAPH ${graph} { ${pattern} } }`;
    for (const source of [store, countingStore(store).store]) {
      assert.equal(await ask(source, `FILTER ${exists(":g")}`), true);
      assert.equal(await ask(source, `FILTER ${exists(":missing")}`), false);
      assert.equal(await ask(source, `FILTER NOT ${exists(":missing")}`), true);
    }
  });
}

test("a missing graph joins like any empty pattern", async () => {
  const store = await loadedStore();
  const cases: [query: string, expected: string[]][] = [
    ["SELECT * { OPTIONAL { GRAPH :missing { BIND(3 AS ?x) } } }", [""]],
    ["SELECT * { GRAPH :g { GRAPH :missing {} } }", []],
    ["SELECT (COUNT(*) AS ?n) { GRAPH :missing { ?s ?p ?o } }", ["n=0"]],
    [
      "SELECT * { VALUES ?y { 1 } MINUS { GRAPH :missing { VALUES ?y { 1 } } } }",
      ["y=1"],
    ],
    [
      "SELECT * { VALUES ?g { :g :missing } FILTER EXISTS { GRAPH ?g {} } }",
      ["g=:g"],
    ],
    // The ?g of an EXISTS stays inside it.
    ["SELECT * { FILTER EXISTS { GRAPH ?g {} } }", [""]],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(await rows(store, query), expected, query);
  }
});

test("FROM NAMED adds one named graph per clause, even an empty one", async () => {
  const store = await loadedStore();
  const cases: [query: string, expected: string[]][] = [
    ["SELECT * FROM NAMED :missing { GRAPH :missing {} }", [""]],
    ["SELECT * FROM NAMED :missing { GRAPH ?g {} }", ["g=:missing"]],
    [
      "SELECT * FROM NAMED :missing FROM NAMED :missing FROM NAMED :g { GRAPH ?g {} }",
      ["g=:g", "g=:missing"],
    ],
    [
      "SELECT * FROM NAMED :missing { FILTER EXISTS { GRAPH :missing {} } }",
      [""],
    ],
    [
      "SELECT * FROM NAMED :missing { FILTER EXISTS { GRAPH ?g { FILTER(true) } } }",
      [""],
    ],
    [
      "SELECT * FROM NAMED :missing { VALUES ?g { :g :missing } FILTER EXISTS { GRAPH ?g {} } }",
      ["g=:missing"],
    ],
    ["SELECT * FROM NAMED :g { GRAPH :h { VALUES ?x { 3 } } }", []],
    ["SELECT * FROM NAMED :g { FILTER EXISTS { GRAPH :h {} } }", []],
    ["SELECT * FROM :g { GRAPH :g {} }", []],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(await rows(store, query), expected, query);
  }
});

test("updates see a named graph while it holds a quad", async () => {
  const cases: [update: string, inserted: boolean][] = [
    ["INSERT { :x :y 1 } WHERE { GRAPH :missing {} }", false],
    // WITH names the default graph of the WHERE clause, which always exists.
    ["WITH :missing INSERT { :x :y 1 } WHERE {}", true],
    ["WITH :g INSERT { :x :y 1 } WHERE { GRAPH :missing {} }", false],
    [
      "INSERT { :x :y 1 } USING NAMED :missing WHERE { GRAPH :missing {} }",
      true,
    ],
    ["INSERT { :x :y 1 } USING NAMED :g WHERE { GRAPH :h {} }", false],
    // An upsert into a new graph needs its OPTIONAL outside GRAPH.
    ["INSERT { :x :y 1 } WHERE { GRAPH :n { OPTIONAL { :a :p ?o } } }", false],
    ["INSERT { :x :y 1 } WHERE { OPTIONAL { GRAPH :n { :a :p ?o } } }", true],
    // RDF/JS stores do not record empty graphs, so CREATE adds nothing.
    ["CREATE GRAPH :n ; INSERT { :x :y 1 } WHERE { GRAPH :n {} }", false],
    ["CLEAR GRAPH :g ; INSERT { :x :y 1 } WHERE { GRAPH :g {} }", false],
    [
      "DELETE DATA { GRAPH :g { :a :p 1 } } ; INSERT { :x :y 1 } WHERE { GRAPH :g {} }",
      false,
    ],
    [
      "DELETE DATA { :d :p 0 } ; INSERT { :x :y 1 } WHERE { GRAPH :g {} }",
      true,
    ],
    [
      "INSERT DATA { GRAPH :n { :a :p 1 } } ; INSERT { :x :y 1 } WHERE { GRAPH :n {} }",
      true,
    ],
  ];
  for (const [update, inserted] of cases) {
    const direct = await loadedStore();
    await run(direct, update);
    assert.equal(await wroteMarker(direct), inserted, update);

    // The same through a transaction over a store that has only match().
    const memory = await loadedStore();
    await updateThrough(memory, update);
    assert.equal(await wroteMarker(memory), inserted, update);
  }
});

/** updateThrough updates a store in a transaction and reads it by match(). */
async function updateThrough(memory: MemoryStore, update: string) {
  const engine = new WazooSparqlEngine({
    store: countingStore(memory).store,
    createTransaction: () => {
      const changes = new MemoryTransaction(memory);
      return {
        add: (quad) => changes.add(quad),
        delete: (quad) => changes.delete(quad),
        commit: () => Promise.resolve(changes.commit()),
        rollback: () => {},
      };
    },
  });
  await engine.execute({ query: PREFIX + update });
}

/** wroteMarker reports whether an update inserted `:x :y 1` into any graph. */
const wroteMarker = (store: RdfStore) =>
  ask(store, "{ :x :y 1 } UNION { GRAPH ?g { :x :y 1 } }");

test("a check after EXISTS uses what EXISTS read", async () => {
  const store = await loadedStore();
  const group = "{ FILTER NOT EXISTS { :zz :p ?x } }";
  for (const [graph, expected] of [
    [":g", [""]],
    [":missing", []],
  ] as const) {
    const { store: source, reads } = countingStore(store);
    const found = await rows(source, `SELECT * { GRAPH ${graph} ${group} }`);
    assert.deepEqual(found, expected);
    // One read for EXISTS, which found no quad and so does not show whether the
    // graph exists, and one that does.
    assert.equal(reads.scans, 2);
  }
});

test("EXISTS checks graphs without another read", async () => {
  const store = await loadedStore();
  const cases: [pattern: string, expected: string[], scans: number][] = [
    ["FILTER EXISTS { GRAPH :missing {} }", [], 1],
    ["FILTER EXISTS { GRAPH :g {} }", [""], 1],
    ["FILTER EXISTS { GRAPH :g { GRAPH :missing {} } }", [], 1],
    ["FILTER NOT EXISTS { GRAPH :g { :zz :p ?x } } GRAPH :missing {}", [], 2],
    // EXISTS read all of :missing, which shows that it holds no quad.
    ["GRAPH :missing { FILTER NOT EXISTS { ?s ?p ?o } }", [], 1],
    // A read of another whole graph, or of one predicate, shows nothing.
    ["FILTER NOT EXISTS { :zz ?p ?o . ?s :none ?o } GRAPH :g {}", [""], 2],
    ["GRAPH :g { FILTER NOT EXISTS { ?s :none ?o } }", [""], 2],
    // What EXISTS read answers for the GRAPH next to it.
    ["FILTER EXISTS { GRAPH :g {} } GRAPH :g {}", [""], 1],
    // The narrow read for EXISTS found nothing, and :g still exists.
    ["FILTER NOT EXISTS { GRAPH :g { :zz :p ?x } } GRAPH :g {}", [""], 2],
    [
      "VALUES ?g { :g :missing } FILTER EXISTS { GRAPH ?g { { BIND(1 AS ?x) } } }",
      ["g=:g"],
      1,
    ],
  ];
  for (const [pattern, expected, scans] of cases) {
    const { store: source, reads } = countingStore(store);
    const found = await rows(source, `SELECT * { ${pattern} }`);
    assert.deepEqual(found, expected, pattern);
    assert.equal(reads.scans, scans, pattern);
  }
});

test("a check uses what EXISTS read last, while the store is the same", async () => {
  const memory = await loadedStore();
  const exists = "(EXISTS { GRAPH :g { ?s ?p ?o } } AS ?e)";
  const { store, reads } = countingStore(memory);
  const query = `SELECT ${exists} { GRAPH :g {} }`;
  assert.deepEqual(await rows(store, query), ["e=true"]);
  assert.equal(reads.scans, 1);

  // One read in full, which a store may ask for, answers the check too.
  const full = countingStore(memory);
  Object.assign(full.store, { readsNarrowly: () => Promise.resolve(false) });
  const nested =
    "SELECT * { GRAPH :g { { SELECT ?x (EXISTS { :a :p 2 } AS ?e) { VALUES ?x { 1 } } } } }";
  assert.deepEqual(await rows(full.store, nested), ["e=false x=1"]);
  assert.equal(full.reads.scans, 1);

  // A store with a version keeps the snapshot for the next request.
  const versioned = countingStore(memory);
  Object.defineProperty(versioned.store, "version", {
    get: () => memory.version,
  });
  const engine = new WazooSparqlEngine({ store: versioned.store });
  const ask = async (pattern: string) => {
    const result = await engine.execute({ query: `${PREFIX}ASK ${pattern}` });
    return result.kind === "ask" && result.data.boolean;
  };
  assert.equal(await ask("{ FILTER EXISTS { GRAPH :g { ?s ?p ?o } } }"), true);
  assert.equal(await ask("{ GRAPH :g {} }"), true);
  assert.equal(versioned.reads.scans, 1);
  assert.equal(await ask("FROM NAMED :h { GRAPH :g {} }"), false);
  await run(memory, "CLEAR GRAPH :g");
  assert.equal(await ask("{ GRAPH :g {} }"), false);

  // Each operation of an update sees what the ones before it wrote.
  const later = await loadedStore();
  await updateThrough(
    later,
    `INSERT { :k :p 1 } WHERE { FILTER EXISTS { GRAPH :g { ?s ?p ?o } } } ;
     CLEAR GRAPH :g ; INSERT { :x :y 1 } WHERE { GRAPH :g {} }`,
  );
  assert.equal(await wroteMarker(later), false);
});

test("a MemoryStore subclass may have its own graphNames", async () => {
  class NamedStore extends MemoryStore {
    public graphNames(): string[] {
      return [];
    }
  }
  const store = new NamedStore((await loadedStore()).getQuads());
  assert.deepEqual(await rows(store, "SELECT * { GRAPH ?g {} }"), [
    "g=:g",
    "g=:h",
  ]);
  assert.equal(await ask(store, "GRAPH :g {}"), true);
  assert.equal(await ask(store, "FILTER EXISTS { GRAPH :missing {} }"), false);
});

/** countingStore has only match() to read, and counts scans and quads sent. */
function countingStore(memory: MemoryStore) {
  const reads = { scans: 0, quads: 0 };
  const store = {
    match(s?: RdfTerm, p?: RdfTerm, o?: RdfTerm, g?: RdfTerm) {
      reads.scans++;
      const stream = new MemoryStream(memory.getQuads(s, p, o, g));
      const on = stream.on.bind(stream);
      stream.on = (event, listener) =>
        on(event, (...values: unknown[]) => {
          if (event === "data") reads.quads++;
          listener(...values);
        });
      return stream;
    },
  } as unknown as RdfStore;
  return { store, reads };
}

test("GRAPH <iri> reads one quad more only when no scan says it exists", async () => {
  const memory = new MemoryStore();
  const quads = Array.from({ length: 50 }, (_, i) => `:s${i} :p ${i} .`);
  await run(memory, `INSERT DATA { GRAPH :g { ${quads.join(" ")} } }`);
  const cases: [pattern: string, scans: number, quads: number][] = [
    // The scans the pattern needs anyway show whether the graph exists.
    ["GRAPH :g { :s1 :p ?o }", 1, 1],
    ["GRAPH :g { OPTIONAL { ?s :p ?o } }", 1, 50],
    ["GRAPH :g { SELECT (COUNT(*) AS ?n) { ?s :p ?o } }", 1, 50],
    ["GRAPH :missing { ?s :p ?o }", 1, 0],
    ["GRAPH :missing { SELECT (COUNT(*) AS ?n) { ?s ?p ?o } }", 1, 0],
    // Nothing else reads the graph, so the check stops at its first quad.
    ["GRAPH :g {}", 1, 1],
    ["GRAPH :missing { VALUES ?x { 3 } }", 1, 0],
    ["GRAPH :g { OPTIONAL { ?s :none ?o } }", 2, 1],
    // One evaluation checks a graph once, and learns from its other reads.
    ["GRAPH ?g { GRAPH :g {} }", 1, 50],
    ["GRAPH ?g { GRAPH :missing {} }", 1, 50],
    ["GRAPH :g {} GRAPH :g { GRAPH :g { BIND(1 AS ?x) } }", 1, 1],
  ];
  for (const [pattern, scans, sent] of cases) {
    const { store, reads } = countingStore(memory);
    await run(store, `SELECT * { ${pattern} }`);
    assert.deepEqual(reads, { scans, quads: sent }, pattern);
  }
});
