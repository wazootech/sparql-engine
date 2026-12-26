import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DataFactory,
  MemoryStore,
  SparqlLimitError,
  WazooSparqlEngine,
} from "@/mod.ts";
import type { RdfStore } from "@/parser/rdf-terms.ts";
import { MemoryStream } from "@/store/quad-stream.ts";

const { namedNode, quad } = DataFactory;
const iri = (name: string) => namedNode("urn:" + name);

/** people has 30 people in 3 teams, each of whom knows the next one. */
function people(): MemoryStore {
  const store = new MemoryStore();
  for (let index = 0; index < 30; index++) {
    const person = iri("p" + index);
    store.addQuad(quad(person, iri("team"), iri("t" + (index % 3))));
    store.addQuad(quad(person, iri("knows"), iri("p" + ((index + 1) % 30))));
  }
  return store;
}

/** counted wraps the quads in a store that only streams, and counts itself. */
function counted(memory: MemoryStore) {
  const count = { reads: 0, quads: 0 };
  const match: RdfStore["match"] = (subject, predicate, object, graph) => {
    const quads = memory.getQuads(
      subject ?? null,
      predicate ?? null,
      object ?? null,
      graph ?? null,
    );
    count.reads++;
    count.quads += quads.length;
    return new MemoryStream(quads) as unknown as ReturnType<RdfStore["match"]>;
  };
  return { count, store: { match } as RdfStore };
}

const JOIN = "?a <urn:team> <urn:t0> . ?a <urn:knows> ?b";
const QUERIES = [
  `SELECT * { ${JOIN} }`,
  `SELECT * { ${JOIN} FILTER EXISTS { ?b <urn:team> <urn:t1> } }`,
  `SELECT * { ${JOIN} OPTIONAL { ?b <urn:team> ?t } }`,
  "SELECT * { ?a <urn:knows>+ <urn:p0> }",
  `SELECT (COUNT(*) AS ?n) { ${JOIN} { SELECT ?b { ?b <urn:team> ?t } } }`,
  `CONSTRUCT { ?a <urn:x> ?b } { ${JOIN} }`,
  "ASK { GRAPH ?g { ?s ?p ?o } }",
  "DESCRIBE <urn:p1>",
];

test("analyze counts the reads that a streaming store sees", async () => {
  for (const query of QUERIES) {
    const { count, store } = counted(people());
    const plan = await new WazooSparqlEngine({ store }).explain({
      query,
      analyze: true,
    });
    assert.ok(count.reads > 0, query);
    assert.equal(plan.work?.storeReads, count.reads, query);
    assert.equal(plan.work?.quadsRead, count.quads, query);
  }
});

test("analyze reads as much as execute does", async () => {
  for (const query of QUERIES) {
    const explained = counted(people());
    const executed = counted(people());
    await new WazooSparqlEngine(explained).explain({ query, analyze: true });
    await new WazooSparqlEngine(executed).execute({ query });
    assert.deepEqual(explained.count, executed.count, query);
  }
});

test("analyze looks up terms of a long pattern as execute does", async () => {
  const store = new MemoryStore();
  for (let index = 0; index < 1200; index++) {
    store.addQuad(quad(iri("p" + index), iri("name"), iri("n" + index)));
  }
  store.addQuad(quad(iri("me"), iri("knows"), iri("p5")));
  const query = "SELECT * { <urn:me> <urn:knows> ?p . ?p <urn:name> ?n }";
  const plan = await new WazooSparqlEngine({ store }).explain({
    query,
    analyze: true,
  });
  assert.equal(plan.work?.quadsRead, 2);
  // Without analyze, a plan lists the size of the whole pattern.
  const { patterns } = await new WazooSparqlEngine({ store }).explain({
    query,
  });
  assert.equal(Math.max(...patterns.map((it) => it.matches ?? 0)), 1200);
});

test("analyze says which patterns it did not read", async () => {
  const store = new MemoryStore();
  for (let index = 0; index < 1200; index++) {
    store.addQuad(quad(iri("p" + index), iri("name"), iri("n" + index)));
  }
  const query = "SELECT * { <urn:me> <urn:knows> ?p . ?p <urn:name> ?n }";
  const engine = new WazooSparqlEngine({ store });
  const { patterns } = await engine.explain({ query, analyze: true });
  const matches = patterns.map((it) => [it.pattern, it.matches]);
  assert.deepEqual(matches.sort(), [
    ["<urn:me> <urn:knows> ?p", 0],
    ["?p <urn:name> ?n", null],
  ]);
});

test("analyze lists every pattern of a join without solutions", async () => {
  const store = new MemoryStore();
  for (let index = 0; index < 1200; index++) {
    store.addQuad(quad(iri("p" + index), iri("name"), iri("n" + index)));
  }
  const query = "SELECT * { <urn:me> <urn:knows> ?p . ?p <urn:name> ?n }";
  const plan = await new WazooSparqlEngine({ store }).explain({
    query,
    analyze: true,
  });
  assert.deepEqual(
    plan.patterns.map(({ rows }) => rows),
    [0, 0],
  );
});

test("rowsBuilt is the smallest maxRows that the query runs with", async () => {
  const engine = new WazooSparqlEngine({ store: people() });
  for (const query of QUERIES) {
    const { work } = await engine.explain({ query, analyze: true });
    const maxRows = work?.rowsBuilt ?? 0;
    await engine.execute({ query, maxRows });
    if (maxRows > 0) {
      await assert.rejects(
        engine.execute({ query, maxRows: maxRows - 1 }),
        SparqlLimitError,
      );
    }
  }
});

test("each pattern has the rows there were after joining it", async () => {
  const written = `${JOIN} . ?b <urn:team> ?t . ?c <urn:team> ?t`;
  for (const reorderPatterns of [true, false]) {
    const engine = new WazooSparqlEngine({ store: people(), reorderPatterns });
    const plan = await engine.explain({
      query: `SELECT * { ${written} }`,
      analyze: true,
    });
    const rows = plan.patterns.map((step) => step.rows);
    assert.equal(rows.length, 4);
    // 10 people in the team, one friend each, and 10 people per friend's team.
    assert.equal(rows.at(-1), 100);
    if (!reorderPatterns) assert.deepEqual(rows, [10, 10, 10, 100]);
  }
});

test("rows covers paths, OPTIONAL and a single pattern", async () => {
  const engine = new WazooSparqlEngine({ store: people() });
  const rowsOf = async (query: string) =>
    (await engine.explain({ query, analyze: true })).patterns.map(
      (step) => step.rows,
    );
  assert.deepEqual(await rowsOf("SELECT * { ?a <urn:team> ?t }"), [30]);
  assert.deepEqual(
    await rowsOf("SELECT * { <urn:p0> <urn:knows>/<urn:knows> ?b }"),
    [1],
  );
  assert.deepEqual(
    await rowsOf(
      "SELECT * { <urn:p0> <urn:team> ?t OPTIONAL { ?a <urn:team> ?t } }",
    ),
    // OPTIONAL is evaluated on its own first, so it builds a row per person.
    [1, 30],
  );
});

test("without analyze the plan has no counts", async () => {
  const engine = new WazooSparqlEngine({ store: people() });
  const query = `SELECT * { ${JOIN} OPTIONAL { ?b <urn:team> ?t } }`;
  const plan = await engine.explain({ query });
  assert.equal("work" in plan, false);
  assert.ok(plan.patterns.every((step) => !("rows" in step)));
});

test("analyze keeps to the limits and refuses updates", async () => {
  const engine = new WazooSparqlEngine({ store: people() });
  await assert.rejects(
    engine.explain({ query: QUERIES[0], analyze: true, maxRows: 5 }),
    SparqlLimitError,
  );
  await assert.rejects(
    engine.explain({ query: "CLEAR ALL", analyze: true }),
    /read queries/,
  );
});
