import assert from "node:assert/strict";
import { test } from "node:test";
import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";
import {
  WazooSparqlEngine,
  type WazooSparqlTransaction,
} from "@/wazoo-sparql-engine.ts";
import { rejected } from "../../test/thrown.ts";

/**
 * DurableStore stands in for a storage backend: it can only be read through
 * RDF/JS `match`, and its transaction writes nothing until it commits. The last
 * change to each quad wins, as in the Worlds backends.
 */
class DurableStore {
  public readonly quads: MemoryStore;
  public scans = 0;

  public constructor(data: string) {
    this.quads = new MemoryStore(parseTurtleQuads(data));
  }

  public match(
    subject?: RdfTerm | null,
    predicate?: RdfTerm | null,
    object?: RdfTerm | null,
    graph?: RdfTerm | null,
  ): ReturnType<RdfStore["match"]> {
    this.scans += 1;
    return this.quads.match(subject, predicate, object, graph);
  }

  public createTransaction(): WazooSparqlTransaction {
    const changes = new Map<string, () => unknown>();
    return {
      add: (quad: RdfQuad) =>
        changes.set(quadDedupKey(quad), () => this.quads.addQuad(quad)),
      delete: (quad: RdfQuad) =>
        changes.set(quadDedupKey(quad), () => this.quads.removeQuad(quad)),
      commit: () => {
        for (const apply of changes.values()) apply();
        return Promise.resolve();
      },
      rollback: () => changes.clear(),
    };
  }

  /** engine returns an engine that can only write through a transaction. */
  public engine(): WazooSparqlEngine {
    return new WazooSparqlEngine({
      store: this as unknown as RdfStore,
      createTransaction: () => this.createTransaction(),
    });
  }
}

function contents(store: MemoryStore): string[] {
  return store
    .getQuads()
    .map((quad) =>
      [quad.subject, quad.predicate, quad.object, quad.graph]
        .map((term) => term.value)
        .join(" ")
        .trim(),
    )
    .sort();
}

/** afterUpdate runs one update request through a transaction. */
async function afterUpdate(data: string, query: string): Promise<string[]> {
  const store = new DurableStore(data);
  await store.engine().execute({ query });
  return contents(store.quads);
}

const X = '<urn:x> <urn:p> "1"';
const KEPT = '<urn:kept> <urn:q> "2"';
const ONLY_KEPT = ["urn:kept urn:q 2"];

test("update through a transaction - a delete finds what the same request inserted", async () => {
  const deletes = [
    "DELETE WHERE { ?s <urn:p> ?o }",
    "DELETE { ?s ?p ?o } WHERE { ?s ?p ?o FILTER(?p = <urn:p>) }",
    "DELETE { ?s ?p ?o } WHERE { ?s ?p ?o FILTER EXISTS { ?s <urn:p> ?o } }",
    `DELETE DATA { ${X} }`,
  ];
  for (const stored of [`${KEPT} .`, `${KEPT} . ${X} .`]) {
    for (const remove of deletes) {
      const query = `INSERT DATA { ${X} } ; ${remove}`;
      assert.deepEqual(await afterUpdate(stored, query), ONLY_KEPT, query);
    }
  }
});

test("update through a transaction - CLEAR and DROP empty what the same request inserted", async () => {
  for (const clear of ["CLEAR ALL", "CLEAR DEFAULT", "DROP ALL"]) {
    const query = `INSERT DATA { ${X} } ; ${clear}`;
    assert.deepEqual(await afterUpdate(`${KEPT} .`, query), [], query);
  }
  const named = `INSERT DATA { GRAPH <urn:g> { ${X} } } ; CLEAR GRAPH <urn:g>`;
  assert.deepEqual(await afterUpdate(`${KEPT} .`, named), ONLY_KEPT);
});

test("update through a transaction - a WHERE clause no longer sees a deleted quad", async () => {
  const query = `DELETE DATA { ${X} } ; INSERT { ?s <urn:copy> ?o } WHERE { ?s <urn:p> ?o }`;
  assert.deepEqual(await afterUpdate(`${KEPT} . ${X} .`, query), ONLY_KEPT);
});

test("update through a transaction - blank nodes from the same request can be deleted", async () => {
  const query =
    'INSERT DATA { _:a <urn:p> [ <urn:p> "1" ] } ; DELETE WHERE { ?s <urn:p> ?o }';
  assert.deepEqual(await afterUpdate(`${KEPT} .`, query), ONLY_KEPT);
});

test("update through a transaction - a later failure writes none of it", async () => {
  const store = new DurableStore(`${KEPT} .`);
  const query = `INSERT DATA { ${X} } ; CLEAR ALL ; LOAD <file:///missing.ttl>`;
  await rejected(() => store.engine().execute({ query }));
  assert.deepEqual(contents(store.quads), ONLY_KEPT);
});

test("update through a transaction - an error while reading the store is reported", async () => {
  const store = new DurableStore(`${KEPT} .`);
  store.match = () => {
    throw new Error("disk gone");
  };
  const query = `INSERT DATA { ${X} } ; DELETE WHERE { ?s ?p ?o }`;
  await rejected(() => store.engine().execute({ query }), Error, "disk gone");
});

test("update through a transaction - data operations alone never read the store", async () => {
  const store = new DurableStore(`${KEPT} .`);
  const query = `INSERT DATA { ${X} } ; DELETE DATA { ${KEPT} }`;
  await store.engine().execute({ query });
  assert.equal(store.scans, 0);
  assert.deepEqual(contents(store.quads), ["urn:x urn:p 1"]);
});

// Every sequence of three of these, against a MemoryStore that applies each
// operation before the next one starts.
const OPERATIONS = [
  `INSERT DATA { ${X} }`,
  `INSERT DATA { GRAPH <urn:g> { ${X} } }`,
  `DELETE DATA { ${X} }`,
  "DELETE WHERE { ?s <urn:p> ?o }",
  "DELETE WHERE { GRAPH ?g { ?s <urn:p> ?o } }",
  "INSERT { ?o2 <urn:p> ?o } WHERE { ?s <urn:q> ?o BIND(IRI(CONCAT('urn:n', ?o)) AS ?o2) }",
  "DELETE { ?s <urn:p> ?o } INSERT { ?s <urn:q> ?o } WHERE { ?s <urn:p> ?o }",
  "WITH <urn:g> DELETE { ?s ?p ?o } INSERT { ?s <urn:r> ?o } WHERE { ?s ?p ?o }",
  "INSERT { ?s <urn:used> ?o } USING <urn:g> WHERE { ?s ?p ?o }",
  "CLEAR DEFAULT",
  "CLEAR NAMED",
  "COPY DEFAULT TO <urn:g>",
  "MOVE <urn:g> TO DEFAULT",
  "ADD <urn:g> TO DEFAULT",
];

test("update through a transaction - matches a store that applies each operation at once", async () => {
  const data = `${KEPT} . <urn:g> { <urn:y> <urn:p> "3" }`;
  for (const first of OPERATIONS) {
    for (const second of OPERATIONS) {
      for (const third of OPERATIONS) {
        const query = [first, second, third].join(" ; ");
        const direct = new MemoryStore(parseTurtleQuads(data));
        await new WazooSparqlEngine({ store: direct }).execute({ query });
        assert.deepEqual(
          await afterUpdate(data, query),
          contents(direct),
          query,
        );
      }
    }
  }
});
