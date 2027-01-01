import type { RdfStore } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import {
  counted,
  people,
} from "@/wazoo-sparql-engine-join-lookups-test-helpers.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * OPTIONAL, UNION and nested groups read only the part of a long pattern that can
 * join with the solutions before them (issue #439). Every read is listed with the
 * quads it gave.
 */

const { namedNode, literal, quad } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);
const large = new MemoryStore([
  ...people(6000),
  ...people(6000).map(({ subject, predicate, object }) =>
    quad(subject, predicate, object, iri("g")),
  ),
  quad(iri("p7"), iri("says"), quad(iri("a"), iri("b"), iri("c"))),
  quad(iri("p7"), iri("age"), literal("7")),
]);
const small = new MemoryStore(people(999));

const SIX = "?s :knows :p7";
const KNOWN = "match ? knows p7 6";
const NAMES = "match ? name ? stopped";
const TEAMS = "match ? team ? stopped";
const ALL_NAMES = "match ? name ? 6000";

/** A pattern's title, text, rows and reads. */
const cases: [title: string, where: string, rows: number, reads: string[]][] = [
  [
    "OPTIONAL",
    `${SIX} OPTIONAL { ?s :name ?n }`,
    6,
    [KNOWN, NAMES, "matchAny [6] name ? 6"],
  ],
  [
    "a known object",
    ":p7 :team ?t OPTIONAL { ?x :team ?t }",
    120,
    ["match p7 team ? 1", TEAMS, "matchAny ? team team7 120"],
  ],
  [
    "a block in OPTIONAL",
    `${SIX} OPTIONAL { ?s :name ?n ; :team ?t }`,
    6,
    [KNOWN, NAMES, TEAMS, "matchAny [6] name ? 6", "matchAny [6] team ? 6"],
  ],
  [
    "UNION, and a branch without the subject",
    `${SIX} { ?s :name ?n } UNION { ?x :age ?n }`,
    6 + 6,
    [KNOWN, NAMES, "matchAny [6] name ? 6", "match ? age ? 1"],
  ],
  [
    "a group",
    `${SIX} { ?s :name ?n }`,
    6,
    [KNOWN, NAMES, "matchAny [6] name ? 6"],
  ],
  [
    "a group in OPTIONAL, with the terms of the outer solutions",
    `${SIX} OPTIONAL { { ?s a :Person } }`,
    6,
    [KNOWN, "match ? type Person stopped", "matchAny [6] type Person 6"],
  ],
  [
    "UNION in a group in OPTIONAL, with the terms of the outer solutions",
    `${SIX} OPTIONAL { { { ?s :name ?n } UNION { ?s :team ?n } } }`,
    12,
    [KNOWN, NAMES, "matchAny [6] name ? 6", TEAMS, "matchAny [6] team ? 6"],
  ],
  [
    "the terms of a solution that is nearer than the outer ones",
    `VALUES ?s { :p1 :p2 } { VALUES ?s { :p1 } { ?s :name ?n } }`,
    1,
    [NAMES, "matchAny p1 name ? 1"],
  ],
  [
    "a nested OPTIONAL, with the terms of its own left side",
    `${SIX} OPTIONAL { ?s :team ?t OPTIONAL { ?s :name ?n } }`,
    6,
    [KNOWN, TEAMS, "matchAny [6] team ? 6", NAMES, "matchAny [6] name ? 6"],
  ],
  [
    "a filter on an outer variable",
    `${SIX} OPTIONAL { ?s :name ?n FILTER(?s = :p1) }`,
    6,
    [KNOWN, NAMES, "matchAny [6] name ? 6"],
  ],
  [
    "terms that no subject can have",
    ":p7 :age ?s OPTIONAL { ?s :name ?n }",
    1,
    ["match p7 age ? 1", NAMES],
  ],
  [
    "no solutions",
    ":nobody :knows ?s OPTIONAL { ?s :name ?n }",
    0,
    ["match nobody knows ? 0", NAMES],
  ],
  [
    "a named graph, without another read to see that it exists",
    "GRAPH :g { VALUES ?s { :p1 } OPTIONAL { ?s :name ?n } }",
    1,
    [NAMES, "matchAny p1 name ? 1"],
  ],
  // The rest reads every quad of its pattern.
  [
    "a nested OPTIONAL does not get the outer terms",
    "VALUES ?s { :nobody } OPTIONAL { ?x :age ?a OPTIONAL { ?s :name ?n } }",
    1,
    ["match ? age ? 1", ALL_NAMES],
  ],
  [
    "a subject that one solution leaves open",
    "VALUES ?s { :p1 UNDEF } OPTIONAL { ?s :name ?n }",
    6001,
    [ALL_NAMES],
  ],
  [
    "a triple term",
    ":p7 :says ?s OPTIONAL { ?s :name ?n }",
    1,
    ["match p7 says ? 1", ALL_NAMES],
  ],
  [
    "half of the quads",
    "?s a :Person OPTIONAL { ?s :name ?n }",
    6000,
    ["match ? type Person 6000", ALL_NAMES],
  ],
  ["MINUS", `${SIX} MINUS { ?s :name ?n }`, 0, [KNOWN, ALL_NAMES]],
  [
    "GRAPH and a subquery",
    `${SIX} OPTIONAL { GRAPH :g { ?s :name ?n } } OPTIONAL { SELECT ?s { ?s :name ?m } }`,
    6,
    [KNOWN, ALL_NAMES, ALL_NAMES],
  ],
  [
    "a block with a property path",
    `${SIX} OPTIONAL { ?s :name ?n ; ^:says ?x }`,
    6,
    [KNOWN, ALL_NAMES, "match ? ? ? 25502"],
  ],
];

for (const [title, where, rows, reads] of cases) {
  test(`solution lookups: ${title}`, async () => {
    const query = `SELECT * { ${where} }`;
    const store = counted(large, true);
    assert.equal(await store.run(query), rows);
    assert.deepEqual(store.reads, reads);
    assert.equal(await counted(large).run(query), rows);
    const engine = new WazooSparqlEngine({ store: large });
    const result = await engine.execute({
      query: `PREFIX : <http://e/> ${query}`,
    });
    assert.ok(result.kind === "select");
    assert.equal(result.data.results.bindings.length, rows);
  });
}

const NAMED = `SELECT * { ${SIX} OPTIONAL { ?s :name ?n } }`;

test("solution lookups: a short pattern is read as before", async () => {
  const store = counted(small, true);
  assert.equal(await store.run(NAMED), 1);
  assert.deepEqual(store.reads, ["match ? knows p7 1", "match ? name ? 999"]);
});

test("solution lookups: a store without matchAny is read as before", async () => {
  const store = counted(large);
  assert.equal(await store.run(NAMED), 6);
  assert.deepEqual(store.reads, [KNOWN, ALL_NAMES]);
});

test("solution lookups: a store that declines reads on, and reads nothing twice", async () => {
  const store = counted(large, false);
  assert.equal(await store.run(NAMED), 6);
  assert.deepEqual(store.reads, [KNOWN, ALL_NAMES, "declined [6] name ?"]);
});

test("solution lookups: options that fix the order of joins turn them off", async () => {
  const custom = { estimateJoinCost: () => 1 };
  for (const options of [{ reorderPatterns: false }, { estimator: custom }]) {
    const store = counted(large, true, options);
    assert.equal(await store.run(NAMED), 6);
    assert.deepEqual(store.reads, [KNOWN, ALL_NAMES]);
  }
});

test("solution lookups: unrelated facts build no rows", async () => {
  const store = new MemoryStore(people(30_000));
  const engine = new WazooSparqlEngine({ store });
  // EXISTS indexes the whole store, and its group must not join that index.
  const group = "{ ?s :name ?n FILTER EXISTS { :p1 :name ?any } }";
  for (const query of [NAMED, `SELECT * { ${SIX} ${group} }`]) {
    const { work } = await engine.explain({
      query: `PREFIX : <http://e/> ${query}`,
      analyze: true,
    });
    assert.ok(work!.rowsBuilt < 200, `${work!.rowsBuilt} rows`);
  }
});

test("solution lookups: explain counts every quad, and analyze those it read", async () => {
  const engine = new WazooSparqlEngine({ store: large });
  const query = `PREFIX : <http://e/> ${NAMED}`;
  const matches = async (analyze: boolean) =>
    (await engine.explain({ query, analyze })).patterns.map(
      (pattern) => pattern.matches,
    );
  assert.deepEqual(await matches(false), [6, 6000]);
  assert.deepEqual(await matches(true), [6, 6]);
});

test("solution lookups: a pattern without known terms is read once, also without pause", async () => {
  let reads = 0;
  const match = (...terms: Parameters<MemoryStore["match"]>) => {
    reads++;
    const stream = large.match(...terms);
    return Object.assign(stream, { pause: undefined, resume: undefined });
  };
  const store = { match, matchAny: () => null } as unknown as RdfStore;
  const query = `PREFIX : <http://e/> SELECT * { :p7 :age ?a OPTIONAL { ?x :name ?n } }`;
  const result = await new WazooSparqlEngine({ store }).execute({ query });
  assert.ok(result.kind === "select");
  assert.equal(result.data.results.bindings.length, 6000);
  assert.equal(reads, 2);
});

test("solution lookups: more than 5,000 terms count as any", async () => {
  const lists = new MemoryStore(people(12_000));
  for (const count of [5000, 5001]) {
    for (let index = 0; index < count; index++) {
      lists.addQuad(quad(iri(`p${index}`), iri("in"), iri(`list${count}`)));
    }
  }
  const lookups = async (count: number) => {
    const store = counted(lists, true);
    const query = `SELECT * { ?s :in :list${count} OPTIONAL { ?s :name ?n } }`;
    assert.equal(await store.run(query), count);
    return store.reads.slice(2);
  };
  assert.deepEqual(await lookups(5000), ["matchAny [5000] name ? 5000"]);
  assert.deepEqual(await lookups(5001), []);

  // A MemoryStore finds each term with a read of its own.
  const names = new MemoryStore();
  for (let index = 0; index < 80_000; index++) {
    names.addQuad(quad(iri(`p${index}`), iri("name"), literal(`${index}`)));
    if (index <= 5000) {
      names.addQuad(quad(iri(`p${index}`), iri("in"), iri("list")));
    }
  }
  const { work } = await new WazooSparqlEngine({ store: names }).explain({
    query:
      "PREFIX : <http://e/> SELECT * { ?s :in :list OPTIONAL { ?s :name ?n } }",
    analyze: true,
  });
  assert.equal(work!.storeReads, 2);
});
