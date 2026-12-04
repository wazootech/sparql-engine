import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { termKey } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import type { WazooSparqlEngineOptions } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rejected } from "../test/thrown.ts";

const PREFIX = "PREFIX : <urn:> ";
const DATA = "@prefix : <urn:> . :a :p 1 . :b :p 2 . :c :p 3 .";

/** setUp returns an engine over three :p triples, and what the store holds. */
function setUp(options: Partial<WazooSparqlEngineOptions> = {}) {
  const store = new MemoryStore(parseTurtleQuads(DATA));
  const engine = new WazooSparqlEngine({ store, ...options });
  const contents = () => store.getQuads().map(termKey).sort();
  return { store, engine, contents };
}

/** CASES pairs each update with the rows it produces, counted by hand. */
const CASES: [name: string, update: string, rows: number][] = [
  ["INSERT WHERE", "INSERT { ?s :q ?o . ?s :r 1 } WHERE { ?s :p ?o }", 3 + 6],
  ["DELETE WHERE", "DELETE WHERE { ?a :p ?b . ?c :p ?d }", 3 + 9 + 6],
  [
    "DELETE and INSERT",
    "DELETE { ?s :p ?o } INSERT { ?s :q ?o } WHERE { ?s :p ?o }",
    3 + 3 + 3,
  ],
  [
    "two operations",
    "INSERT DATA { :d :p 4 } ; INSERT { ?s :q ?o } WHERE { ?s :p ?o }",
    4 + 4,
  ],
  ["COPY twice", "COPY DEFAULT TO :g ; COPY DEFAULT TO :h", 3 + 3],
  ["ADD", "ADD DEFAULT TO :g", 3],
  ["MOVE", "MOVE DEFAULT TO :g", 3 + 3],
  ["CLEAR", "CLEAR DEFAULT", 3],
  [
    "LOAD SILENT",
    "CLEAR DEFAULT ; LOAD SILENT <file:///x.ttl> INTO GRAPH :g",
    3 + 3,
  ],
];

for (const [name, update, rows] of CASES) {
  test(`maxRows - ${name} over the limit writes nothing`, async () => {
    const query = PREFIX + update;
    const readTextFile = () => Promise.resolve(DATA);
    const unlimited = setUp({ readTextFile });
    await unlimited.engine.execute({ query });
    const limited = setUp({ readTextFile });
    const before = limited.contents();
    const error = await rejected(
      () => limited.engine.execute({ query, maxRows: rows - 1 }),
      SparqlLimitError,
    );
    assert.equal(error.kind, "rows");
    assert.deepEqual(limited.contents(), before);
    await limited.engine.execute({ query, maxRows: rows });
    assert.deepEqual(limited.contents(), unlimited.contents());
  });
}

test("maxRows - INSERT DATA and DELETE DATA produce no rows", async () => {
  const { engine, store } = setUp();
  const query = `${PREFIX} INSERT DATA { :d :p 4 , 5 } ; DELETE DATA { :a :p 1 }`;
  await engine.execute({ query, maxRows: 0 });
  assert.equal(store.size, 4);
});

test("maxRows - a transaction is rolled back, not committed", async () => {
  const calls: string[] = [];
  const { engine } = setUp({
    createTransaction: () => ({
      add: (item: RdfQuad) => calls.push(`add ${item.object.value}`),
      delete: () => calls.push("delete"),
      commit: () => {
        calls.push("commit");
        return Promise.resolve();
      },
      rollback: () => calls.push("rollback"),
    }),
  });
  const query = `${PREFIX} INSERT { ?s :q ?o } WHERE { ?s :p ?o }`;
  await rejected(() => engine.execute({ query, maxRows: 4 }), SparqlLimitError);
  assert.deepEqual(calls, ["add 1", "rollback"]);
});

test("timeoutMs - an update whose time is up writes nothing", async () => {
  const wait = () => {
    const end = performance.now() + 5;
    while (performance.now() < end);
    return undefined;
  };
  const { engine, contents } = setUp({ functions: { "urn:wait": wait } });
  const before = contents();
  const query = `${PREFIX}
    INSERT DATA { :d :p 4 } ;
    INSERT { ?s :q ?o } WHERE { ?s :p ?o BIND(:wait() AS ?w) }`;
  const error = await rejected(
    () => engine.execute({ query, timeoutMs: 5 }),
    SparqlLimitError,
  );
  assert.equal(error.kind, "time");
  assert.deepEqual(contents(), before);
});

test("signal - an operation that is aborted writes nothing", async () => {
  const controller = new AbortController();
  const stop = () => {
    controller.abort(new Error("stop here"));
    return undefined;
  };
  const { engine, contents } = setUp({ functions: { "urn:stop": stop } });
  const before = contents();
  await rejected(
    () =>
      engine.execute({
        query: `${PREFIX} INSERT { ?s :q ?o } WHERE { ?s :p ?o BIND(:stop() AS ?w) }`,
        signal: controller.signal,
      }),
    Error,
    "stop here",
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(contents(), before);
});

test("an update without limits keeps the operations before a failure", async () => {
  const { engine, store } = setUp();
  const query = `${PREFIX} INSERT DATA { :d :p 4 } ; LOAD <http://127.0.0.1/x>`;
  await rejected(() => engine.execute({ query }), Error);
  assert.equal(store.size, 4);
});
