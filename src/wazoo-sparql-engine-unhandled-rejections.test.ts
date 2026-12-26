import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { DataFactory, MemoryStore, WazooSparqlEngine } from "@/mod.ts";
import type { RdfStore } from "@/parser/rdf-terms.ts";

const { namedNode, quad } = DataFactory;
const iri = (name: string) => namedNode("urn:" + name);

/** unhandledIn runs a request that must reject, and returns what nothing handled. */
async function unhandledIn(request: () => Promise<unknown>): Promise<string[]> {
  const unhandled: string[] = [];
  const listener = (reason: unknown): void => {
    unhandled.push(String(reason));
  };
  process.on("unhandledRejection", listener);
  try {
    await assert.rejects(request);
    // The event comes after the microtasks, so wait for a few timers.
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  } finally {
    process.off("unhandledRejection", listener);
  }
  return unhandled;
}

/** failingStore gives an error for every read, some at once and some later. */
function failingStore(): RdfStore {
  let reads = 0;
  const match = () => {
    if (reads++ % 2 === 0) throw new Error("no connection");
    const stream = {
      on(event: string, listener: (error: Error) => void) {
        if (event === "error") {
          setTimeout(() => listener(new Error("connection lost")), 1);
        }
        return stream;
      },
    };
    return stream;
  };
  return { match } as unknown as RdfStore;
}

function memoryStore(): MemoryStore {
  return new MemoryStore([quad(iri("s"), iri("p"), iri("o"))]);
}

const QUERIES = {
  "a syntax error": "SELECT * WHERE {",
  "an unknown prefix": "SELECT * { ?s missing:p ?o }",
  "one pattern": "SELECT * { ?s ?p ?o }",
  "a join": "SELECT * { ?s <urn:p> ?o . ?s <urn:q> ?x . ?o ?y ?z }",
  "a path": "SELECT * { ?s <urn:p>+ ?o . ?s <urn:q> ?x }",
  EXISTS:
    "ASK { ?s ?p ?o FILTER EXISTS { ?s <urn:p> ?x . <urn:s> <urn:q> ?y } }",
  "GRAPH ?g": "SELECT * { GRAPH ?g { ?s ?p ?o . ?o ?q ?x } }",
  DESCRIBE: "DESCRIBE <urn:s>",
  "an unsupported SERVICE": "SELECT * { SERVICE <urn:x> { ?s ?p ?o } }",
  "an update": "DELETE { ?s ?p ?o } WHERE { ?s ?p ?o . ?s <urn:p> ?x }",
};

for (const [name, query] of Object.entries(QUERIES)) {
  test(`an aborted request with ${name} leaves no unhandled rejection`, async () => {
    const engine = new WazooSparqlEngine({ store: memoryStore() });
    const signal = AbortSignal.abort(new Error("stop"));
    const run = () => engine.execute({ query, signal });
    assert.deepEqual(await unhandledIn(run), []);
    for (const analyze of [false, true]) {
      const explain = () => engine.explain({ query, signal, analyze });
      assert.deepEqual(await unhandledIn(explain), []);
    }
  });

  test(`${name} with a failing store and an abort leaves none either`, async () => {
    const engine = new WazooSparqlEngine({ store: failingStore() });
    const controller = new AbortController();
    const { signal } = controller;
    const run = () => {
      const response = engine.execute({ query, signal });
      controller.abort(new Error("stop"));
      return response;
    };
    assert.deepEqual(await unhandledIn(run), []);
    const failing = () => engine.execute({ query });
    assert.deepEqual(await unhandledIn(failing), []);
  });
}

test("an aborted signal still rejects with its own reason", async () => {
  const engine = new WazooSparqlEngine({ store: memoryStore() });
  const signal = AbortSignal.abort(new Error("stop"));
  const query = "SELECT * { ?s ?p ?o }";
  await assert.rejects(engine.execute({ query, signal }), /stop/);
});
