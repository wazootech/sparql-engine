import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DataFactory,
  MemoryStore,
  WazooSparqlEngine,
  type WazooSparqlEngineOptions,
} from "@/mod.ts";

const { namedNode, quad, literal } = DataFactory;
const person = namedNode("urn:ada");
function fixture(options: Partial<WazooSparqlEngineOptions> = {}) {
  const store = new MemoryStore([
    quad(person, namedNode("urn:name"), literal("Ada")),
    quad(person, namedNode("urn:tag"), literal("math")),
    quad(person, namedNode("urn:tag"), literal("code")),
  ]);
  return new WazooSparqlEngine({ store, ...options });
}

test("explain follows execute's join order for optimized, written and custom plans", async () => {
  const query = "SELECT * WHERE { ?s <urn:tag> ?tag . ?s <urn:name> ?name }";
  for (const [engine, first] of [
    [fixture(), "name"],
    [fixture({ reorderPatterns: false }), "tag"],
    [
      fixture({
        estimator: {
          estimateJoinCost: (_subject, _predicate, object) =>
            object === "tag" ? 0 : 1,
        },
      }),
      "tag",
    ],
  ] as const) {
    const plan = await engine.explain({ query });
    const result = await engine.execute({ query });
    assert.equal(result.kind, "select");
    // Each join extends the binding with one new object variable. SELECT * keeps those keys.
    const joined = Object.keys(result.data.results.bindings[0]).filter(
      (key) => key !== "s",
    );
    assert.equal(joined[0], first);
    assert.deepEqual(
      plan.patterns.map((step) => step.pattern),
      joined.map((name) => `?s <urn:${name}> ?${name}`),
    );
    assert.deepEqual(plan.warnings, []);
  }
});

test("explain counts independent scans without producing the Cartesian product", async () => {
  const plan = await fixture().explain({
    query: "SELECT * WHERE { ?a ?b ?c . ?s <urn:tag> ?t }",
    maxRows: 1,
  });
  assert.deepEqual(plan, {
    patterns: [
      { pattern: "?s <urn:tag> ?t", order: 1, matches: 2, estimatedRows: 2 },
      { pattern: "?a ?b ?c", order: 2, matches: 3, estimatedRows: 6 },
    ],
    warnings: [
      { code: "UNBOUND_PATTERN", pattern: "?a ?b ?c" },
      { code: "CROSS_JOIN", pattern: "?a ?b ?c" },
    ],
  });
});

test("OPTIONAL and subqueries have independent planning scopes", async () => {
  const plan = await fixture().explain({
    query:
      "SELECT * WHERE { ?s <urn:name> ?n OPTIONAL { ?s <urn:tag> ?tag } {SELECT ?x WHERE { ?x <urn:missing> ?y }} }",
  });
  assert.deepEqual(
    plan.patterns.map((step) => [step.order, step.matches]),
    [
      [1, 1],
      [2, 2],
      [3, 0],
    ],
  );
  assert.deepEqual(plan.warnings, []);
});

test("paths retain written order, count pairs and have no estimate", async () => {
  const plan = await fixture().explain({
    query: "SELECT * WHERE { ?s <urn:tag>+ ?tag . ?s <urn:name> ?name }",
  });
  assert.deepEqual(plan.patterns[0], {
    pattern: "?s <urn:tag>+ ?tag",
    order: 1,
    matches: 2,
    estimatedRows: null,
  });
  assert.deepEqual(plan.warnings, []);
});

test("explain refuses updates and honors cancellation without leaking state", async () => {
  const engine = fixture();
  await assert.rejects(engine.explain({ query: "CLEAR ALL" }), /read queries/);
  const query = "SELECT * WHERE { ?s ?p ?o }";
  await assert.rejects(
    engine.explain({ query, signal: AbortSignal.abort(new Error("stop")) }),
    /stop/,
  );
  const [one, two] = await Promise.all([
    engine.explain({ query }),
    engine.explain({ query: "ASK { ?s <urn:name> ?n }" }),
  ]);
  assert.equal(one.patterns[0].matches, 3);
  assert.equal(two.patterns.length, 1);
  assert.equal(two.patterns[0].matches, 1);
});

test("explain honors the active FROM dataset and resolves relative IRIs", async () => {
  const store = new MemoryStore([
    quad(
      person,
      namedNode("https://example.org/name"),
      literal("Ada"),
      namedNode("https://example.org/selected"),
    ),
    quad(person, namedNode("https://example.org/name"), literal("Other")),
  ]);
  const plan = await fixture({ store }).explain({
    baseIri: "https://example.org/",
    query: "SELECT * FROM <selected> WHERE { ?s <name> ?n }",
  });
  assert.deepEqual(plan.patterns, [
    {
      pattern: "?s <https://example.org/name> ?n",
      order: 1,
      matches: 1,
      estimatedRows: 1,
    },
  ]);
});

test("explain keeps connected estimates scoped to previously bound variables", async () => {
  const plan = await fixture().explain({
    query: "ASK { ?s <urn:name> ?n . ?s <urn:tag> ?tag }",
  });
  assert.deepEqual(
    plan.patterns.map((step) => step.estimatedRows),
    [1, 2],
  );
  assert.deepEqual(plan.warnings, []);
});

test("CROSS_JOIN distinguishes shared and unrelated fixed subjects", async () => {
  const engine = fixture({ reorderPatterns: false });
  const plan = await engine.explain({
    query:
      "SELECT * WHERE { <urn:ada> <urn:name> ?n . <urn:ada> <urn:tag> ?t . <urn:bob> <urn:tag> ?other }",
  });
  assert.deepEqual(plan.warnings, [
    { code: "CROSS_JOIN", pattern: "<urn:bob> <urn:tag> ?other" },
  ]);
});

test("an unrelated OPTIONAL can multiply rows without a warning", async () => {
  const engine = fixture();
  const query =
    "SELECT * WHERE { ?s <urn:name> ?n OPTIONAL { ?x <urn:tag> ?t } }";
  assert.deepEqual((await engine.explain({ query })).warnings, []);
  const result = await engine.execute({ query });
  assert.equal(result.kind, "select");
  assert.equal(result.data.results.bindings.length, 2);
});
