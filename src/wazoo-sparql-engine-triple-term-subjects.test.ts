import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { termKey } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const PREFIX = "PREFIX : <http://e/>";
const TERM = "<<(:x :y :z)>>";
const iri = (name: string) => DataFactory.namedNode(`http://e/${name}`);
const inner = DataFactory.quad(iri("x"), iri("y"), iri("z"));
// Triples that earlier versions could store, with a valid one next to them.
const OLD_QUADS = [
  DataFactory.quad(inner, iri("b"), iri("c")),
  DataFactory.quad(iri("s"), iri("b"), iri("o")),
];

function contents(store: MemoryStore): string[] {
  return store.getQuads(null, null, null, null).map(termKey).sort();
}

/** update runs a request on a store, and returns its error message, if any. */
async function update(store: MemoryStore, request: string): Promise<string> {
  try {
    await new WazooSparqlEngine({ store }).execute({
      query: `${PREFIX} ${request}`,
    });
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("INSERT DATA rejects a triple term as a subject, at any depth", async () => {
  const invalid = [
    `${TERM} :b :c`,
    `GRAPH :g { ${TERM} :b :c }`,
    `:a :b <<(${TERM} :p :o)>>`,
    `:a :b <<(:s :p <<(${TERM} :p :o)>>)>>`,
    `:a :b [ :c <<(${TERM} :p :o)>> ]`,
    `<< ${TERM} :q :w ~ :r >> :b :c`,
  ];
  for (const data of invalid) {
    const store = new MemoryStore();
    // The valid operation before it must not be applied either.
    const request = `INSERT DATA { :s :b :o } ; INSERT DATA { ${data} }`;
    assert.match(await update(store, request), /triple term only as an object/);
    assert.deepEqual(contents(store), [], data);
  }
});

test("INSERT DATA still takes triple terms as objects and reifiers", async () => {
  const valid: [string, number][] = [
    [`:a :b ${TERM}`, 1],
    [`:a :b <<(:s :p ${TERM})>>`, 1],
    ["<< :x :y :z ~ :r >> :b :c", 2],
    ["<< << :x :y :z ~ :r >> :q :w ~ :r2 >> :b :c", 3],
    [`:x :y ${TERM} {| :d :e |}`, 3],
  ];
  for (const [data, count] of valid) {
    const store = new MemoryStore();
    assert.equal(await update(store, `INSERT DATA { ${data} }`), "", data);
    assert.equal(contents(store).length, count, data);
  }
});

test("a stored triple with a triple term subject can be deleted", async () => {
  for (const request of [
    `DELETE DATA { ${TERM} :b :c }`,
    "DELETE { ?s ?p :c } WHERE { ?s ?p :c }",
    "DELETE WHERE { ?s ?p :c }",
  ]) {
    const store = new MemoryStore(OLD_QUADS);
    assert.equal(await update(store, request), "", request);
    assert.deepEqual(contents(store), [termKey(OLD_QUADS[1])], request);
  }
});

test("DELETE/INSERT fails before it loses a replacement", async () => {
  for (const request of [
    "DELETE { ?s :b ?o } INSERT { ?s :b2 ?o } WHERE { ?s :b ?o }",
    `DELETE { ${TERM} :b ?o } INSERT { ${TERM} :b2 ?o } WHERE { ?s :b ?o }`,
    "DELETE { ?s :b ?o } INSERT { :a :b2 <<(?s :b ?o)>> } WHERE { ?s :b ?o }",
  ]) {
    // Whichever triple is found first, neither may be deleted.
    for (const quads of [OLD_QUADS, [...OLD_QUADS].reverse()]) {
      const store = new MemoryStore(quads);
      const before = contents(store);
      assert.match(await update(store, request), /would lose data/, request);
      assert.deepEqual(contents(store), before, request);
    }
  }
});

test("a failed DELETE/INSERT rolls its transaction back", async () => {
  const store = new MemoryStore(OLD_QUADS);
  const calls: string[] = [];
  const engine = new WazooSparqlEngine({
    store,
    createTransaction: () => ({
      add: () => void calls.push("add"),
      delete: () => void calls.push("delete"),
      commit: async () => void calls.push("commit"),
      rollback: () => void calls.push("rollback"),
    }),
  });
  const query = `${PREFIX} DELETE { ?s :b ?o } INSERT { ?s :b2 ?o } WHERE { ?s :b ?o }`;
  await assert.rejects(engine.execute({ query }), /would lose data/);
  assert.deepEqual(calls, ["rollback"]);
});

test("DELETE/INSERT goes ahead when no replacement is lost", async () => {
  const requests: [string, number][] = [
    // The old triple is not deleted, so leaving out its copy loses nothing.
    ["DELETE { :s :b ?o } INSERT { ?s :b2 ?o } WHERE { ?s :b ?o }", 2],
    ["INSERT { ?s :b2 ?o } WHERE { ?s :b ?o }", 3],
    // The old triple is deleted, and everything written for it is inserted.
    ["DELETE { ?s :b ?o } INSERT { :a :was ?s } WHERE { ?s :b ?o }", 2],
    // An unbound variable leaves the triple out, whatever its subject is.
    ["DELETE { ?s :b ?o } INSERT { ?s :b2 ?none } WHERE { ?s :b ?o }", 0],
    ["DELETE { ?s :b ?o } INSERT { ?s ?o 1 } WHERE { :s :b ?o . ?s :b ?o }", 2],
  ];
  for (const [request, count] of requests) {
    const store = new MemoryStore(OLD_QUADS);
    assert.equal(await update(store, request), "", request);
    assert.equal(contents(store).length, count, request);
  }
});
