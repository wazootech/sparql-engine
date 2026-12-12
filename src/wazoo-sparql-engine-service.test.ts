import { DataFactory } from "@/term/mod.ts";
import { MemoryStore as Store } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { namedNode, literal, quad } = DataFactory;

test("WazooSparqlEngine - SERVICE fails instead of reading the local store", async () => {
  const store = new Store();
  store.addQuad(
    quad(
      namedNode("http://example.org/alice"),
      namedNode("http://xmlns.com/foaf/0.1/name"),
      literal("Ethan"),
    ),
  );
  const engine = new WazooSparqlEngine({ store });

  await assert.rejects(
    engine.execute({
      query: `SELECT ?name WHERE { SERVICE <http://example.org/sparql> { ?person <http://xmlns.com/foaf/0.1/name> ?name } }`,
    }),
    /SERVICE/,
  );
});

test("WazooSparqlEngine - SERVICE SILENT keeps the solutions it is joined with", async () => {
  const store = new Store();
  store.addQuad(
    quad(
      namedNode("http://example.org/alice"),
      namedNode("http://xmlns.com/foaf/0.1/name"),
      literal("Ethan"),
    ),
  );
  const engine = new WazooSparqlEngine({ store });

  const result = await engine.execute({
    query: `SELECT ?person ?name WHERE { ?person <http://xmlns.com/foaf/0.1/name> ?local . SERVICE SILENT <http://example.org/sparql> { ?person <http://xmlns.com/foaf/0.1/name> ?name } }`,
  });

  assert.deepStrictEqual(result.kind, "select");
  if (result.kind === "select") {
    const rows = result.data.results.bindings;
    assert.deepStrictEqual(rows.length, 1);
    assert.deepStrictEqual(rows[0].person.value, "http://example.org/alice");
    assert.deepStrictEqual(rows[0].name, undefined);
  }
});
