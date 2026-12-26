import assert from "node:assert/strict";
import { test } from "node:test";
import { DataFactory, MemoryStore, WazooSparqlEngine } from "@/mod.ts";
import type { Triple } from "@/parser/sparql-parser.ts";

const { namedNode, literal, quad } = DataFactory;
const iri = (name: string) => namedNode("urn:" + name);
const PEOPLE = 100;

/** people each have a name and a tag, and know the next one. */
function people(): MemoryStore {
  const store = new MemoryStore();
  for (let index = 0; index < PEOPLE; index++) {
    const person = iri("p" + index);
    store.addQuad(quad(person, iri("name"), literal("n" + index)));
    store.addQuad(quad(person, iri("tag"), literal("t" + index)));
    store.addQuad(
      quad(person, iri("knows"), iri("p" + ((index + 1) % PEOPLE))),
    );
  }
  store.addQuad(quad(iri("cfg"), iri("on"), literal("yes")));
  store.addQuad(quad(iri("cfg"), iri("via"), iri("x")));
  store.addQuad(quad(iri("cfg"), iri("via"), iri("y")));
  store.addQuad(quad(iri("x"), iri("to"), iri("end")));
  store.addQuad(quad(iri("y"), iri("to"), iri("end")));
  return store;
}

/** engines join in the best order, in the written one, and by an estimator. */
function engines(): WazooSparqlEngine[] {
  const store = people();
  return [
    new WazooSparqlEngine({ store }),
    new WazooSparqlEngine({ store, reorderPatterns: false }),
    new WazooSparqlEngine({
      store,
      estimator: { estimateJoinCost: () => 1 },
    }),
  ];
}

/** warningsFor lists the warnings, which must not depend on the order. */
async function warningsFor(where: string): Promise<string[]> {
  const found: string[] = [];
  for (const engine of engines()) {
    const { warnings } = await engine.explain({
      query: `SELECT * { ${where} }`,
    });
    found.push(warnings.map(({ code }) => code).join(" "));
  }
  assert.equal(new Set(found).size, 1, `${where}: ${found.join(" | ")}`);
  return found[0] === "" ? [] : found[0]!.split(" ");
}

test("a blank node shared by two patterns joins them in the estimate", async () => {
  for (const engine of engines()) {
    const plan = await engine.explain({
      query: "SELECT * { ?s <urn:knows> [ <urn:name> ?n ] }",
      analyze: true,
    });
    const last = plan.patterns.at(-1);
    assert.equal(last?.rows, PEOPLE);
    assert.equal(last?.estimatedRows, PEOPLE);
    assert.deepEqual(plan.warnings, []);
  }
});

test("a variable shared with a path keeps later estimates down", async () => {
  for (const engine of engines()) {
    const plan = await engine.explain({
      query:
        "SELECT * { ?s <urn:name> ?n . ?s <urn:knows>? ?k . ?s <urn:tag> ?t }",
      analyze: true,
    });
    const [name, path, tag] = plan.patterns;
    assert.equal(name?.estimatedRows, PEOPLE);
    assert.equal(path?.estimatedRows, null);
    // Each person reaches two nodes, and each name or tag only itself.
    assert.equal(tag?.rows, 2 * PEOPLE);
    const estimate = tag?.estimatedRows ?? 0;
    assert.ok(estimate >= PEOPLE && estimate <= 2 * PEOPLE, `${estimate}`);
  }
});

test("a path end that an earlier pattern binds counts at either side", async () => {
  const [engine] = engines();
  const last = async (path: string) =>
    (
      await engine!.explain({
        query: `SELECT * { ?s <urn:knows> ?o . ${path} . ?s <urn:tag> ?t }`,
      })
    ).patterns.at(-1)?.estimatedRows;
  assert.equal(await last("?s <urn:name>|<urn:tag> ?x"), 2 * PEOPLE);
  assert.equal(await last("?x ^(<urn:name>|<urn:tag>) ?o"), 2 * PEOPLE);
  // Nothing is shared, so every pair goes with every row.
  assert.equal(await last("?x <urn:name>|<urn:tag> ?y"), PEOPLE * 2 * PEOPLE);
});

test("a pattern without variables is no cross join", async () => {
  const fixed = "<urn:cfg> <urn:on> 'yes'";
  const names = "?s <urn:name> ?n";
  assert.deepEqual(await warningsFor(`${fixed} . ${names}`), []);
  assert.deepEqual(await warningsFor(`${names} . ${fixed}`), []);
  // It doesn't hide a cross join between others, not even by its subject.
  assert.deepEqual(await warningsFor(`${fixed} . ${names} . ?x <urn:tag> ?t`), [
    "CROSS_JOIN",
  ]);
  assert.deepEqual(
    await warningsFor(`${fixed} . ${names} . <urn:cfg> <urn:via> ?v`),
    ["CROSS_JOIN"],
  );
});

test("a path between fixed ends is a cross join if it connects them twice", async () => {
  const names = "?s <urn:name> ?n";
  assert.deepEqual(
    await warningsFor(`${names} . <urn:cfg> <urn:via>/<urn:to> <urn:end>`),
    ["CROSS_JOIN"],
  );
  assert.deepEqual(
    await warningsFor(`<urn:cfg> <urn:via>/<urn:to> <urn:end> . ${names}`),
    ["CROSS_JOIN"],
  );
  // The scan finds all that the first end reaches, but only the other end counts.
  for (const path of ["knows>+", "knows>*", "knows>?"]) {
    const fixed = `<urn:p1> <urn:${path} <urn:p2>`;
    assert.deepEqual(await warningsFor(`${names} . ${fixed}`), [], path);
    assert.deepEqual(await warningsFor(`${fixed} . ${names}`), [], path);
  }
});

test("only the pairs of a path that can join count in later estimates", async () => {
  const [engine] = engines();
  const steps = async (path: string) =>
    (
      await engine!.explain({
        query: `SELECT * { ${path} . ?s <urn:name> ?n }`,
        analyze: true,
      })
    ).patterns;
  for (const [path, matches, rows] of [
    ["<urn:p1> <urn:knows>+ <urn:p2>", PEOPLE, PEOPLE],
    ["<urn:p1> <urn:knows>* <urn:p2>", PEOPLE, PEOPLE],
    ["<urn:p1> <urn:knows>? <urn:p2>", 2, PEOPLE],
    ["<urn:p1> <urn:knows>+ <urn:cfg>", PEOPLE, 0],
    ["<urn:cfg> <urn:via>/<urn:to> <urn:end>", 2, 2 * PEOPLE],
    ["?s <urn:knows>+ ?s", PEOPLE * PEOPLE, PEOPLE],
  ] as const) {
    const [first, last] = await steps(path);
    assert.equal(first?.matches, matches, path);
    assert.equal(last?.rows, rows, path);
    assert.equal(last?.estimatedRows, rows, path);
  }
});

test("a store's statistics may leave out blank nodes", async () => {
  const memory = people();
  const store = Object.assign(memory, {
    estimateStats: ({ subject, object }: Triple) => {
      const distinctByVar: Record<string, number> = {};
      for (const term of [subject, object]) {
        if (term.termType === "Variable") distinctByVar[term.value] = PEOPLE;
      }
      return { candidates: PEOPLE, distinctByVar };
    },
  });
  const estimator = { estimateJoinCost: () => 1 };
  const engine = new WazooSparqlEngine({ store, estimator });
  const plan = await engine.explain({
    query: "SELECT * { ?s <urn:knows> [ <urn:name> ?n ] }",
  });
  assert.equal(plan.patterns.at(-1)?.estimatedRows, PEOPLE);
});

test("a scan without a fixed term warns, also with a blank node", async () => {
  for (const where of [
    "?s ?p ?o",
    "[] ?p ?o",
    "?s ?p []",
    "?s ?p <<( ?a ?b ?c )>>",
    "?s ?p <<( <urn:a> <urn:b> <urn:c> )>>",
  ]) {
    assert.deepEqual(await warningsFor(where), ["UNBOUND_PATTERN"], where);
  }
  for (const where of ["[] <urn:tag> ?o", "[] ?p 'yes'", "<urn:cfg> ?p []"]) {
    assert.deepEqual(await warningsFor(where), [], where);
  }
});

test("each scan and warning in GRAPH names its graph", async () => {
  const graphs = [iri("g1"), iri("g2")];
  const store = new MemoryStore(
    graphs.map((graph) => quad(iri("a"), iri("p"), iri("b"), graph)),
  );
  store.addQuad(quad(iri("a"), iri("p"), iri("b")));
  const engine = new WazooSparqlEngine({ store });
  for (const analyze of [false, true]) {
    const graphsOf = async (where: string) => {
      const query = `SELECT * { ${where} }`;
      const plan = await engine.explain({ query, analyze });
      const { patterns, warnings } = plan;
      assert.equal("graph" in plan, false);
      return [patterns, warnings].map((items) =>
        items.map(({ graph }) => graph ?? "default"),
      );
    };
    assert.deepEqual(await graphsOf("GRAPH ?g { ?s ?p ?o } ?s <urn:p> ?o"), [
      ["<urn:g1>", "<urn:g2>", "default"],
      ["<urn:g1>", "<urn:g2>"],
    ]);
    assert.deepEqual(
      await graphsOf(
        "GRAPH <urn:g1> { ?s <urn:p> ?o OPTIONAL { ?s ?p ?x } GRAPH <urn:g2> { ?s <urn:p> ?y } { SELECT * { ?s <urn:p> ?z } } }",
      ),
      [["<urn:g1>", "<urn:g1>", "<urn:g2>", "<urn:g1>"], ["<urn:g1>"]],
    );
  }
  const plan = await engine.explain({ query: "SELECT * { ?s ?p ?o }" });
  assert.equal("graph" in plan.patterns[0]!, false);
  assert.equal("graph" in plan.warnings[0]!, false);
});
