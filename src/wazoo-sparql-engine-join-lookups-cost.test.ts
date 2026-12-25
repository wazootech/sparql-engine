import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { type Lookup, lookUpPattern } from "@/evaluator/look-up-pattern.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStore,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/* Joins that lookups must not make worse than reading every pattern in full. */

const { namedNode, quad } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);
const range = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));

/** lookingUp is a store with matchAny(), which lists how many quads it gave. */
function lookingUp(memory: MemoryStore, anyGraph = false) {
  const reads: number[] = [];
  const give = (quads: RdfQuad[]) => {
    reads.push(quads.length);
    return new MemoryStream(quads);
  };
  const has = (terms: RdfTerm[] | null, term: RdfTerm): boolean =>
    terms === null || terms.some((one) => one.equals(term));
  const store: RdfSource<RdfQuad> & MatchAnyHook = {
    match: (...terms) => give(memory.getQuads(...terms)),
    matchAny: (some, predicate, others, graph) =>
      give(
        memory
          .getQuads(null, predicate, null, anyGraph ? null : graph)
          .filter((it) => has(some, it.subject) && has(others, it.object)),
      ),
  };
  return { store, reads };
}

async function rowsOf(
  store: RdfSource<RdfQuad>,
  where: string,
  maxRows?: number,
): Promise<string[]> {
  const query = `PREFIX : <http://e/> SELECT * { ${where} }`;
  const engine = new WazooSparqlEngine({
    store: store as RdfStore<RdfQuad>,
  });
  const result = await engine.execute({ query, maxRows });
  assert.ok(result.kind === "select");
  return result.data.results.bindings.map((row) => JSON.stringify(row));
}

/** towns has 999 people in five cities, who are members and know four others. */
const towns = new MemoryStore(
  range(999, (index) => {
    const person = iri(`u${index}`);
    return [
      quad(person, iri("city"), iri(`c${index % 5}`)),
      quad(iri("org"), iri("member"), person),
      ...range(4, (more) =>
        quad(
          person,
          iri("knows"),
          iri(`u${(index * 7 + more * 13 + 1) % 999}`),
        ),
      ),
    ];
  }).flat(),
);

const growing: [where: string, rows: number][] = [
  ["?a :city ?c . ?b :city ?c . ?a :knows ?b", 798],
  [
    "?a :city ?c . ?b :city ?c . ?a :knows ?b . ?d :city ?c . ?b :knows ?d",
    642,
  ],
  ["?x :member ?a . ?x :member ?b . ?a :knows ?b", 3996],
  // The first pattern is no good start, and shares nothing with the last.
  ["?a :city ?c . ?b :city ?c . ?b :knows ?b", 600],
];

for (const [where, rows] of growing) {
  test(`a join does not multiply its rows: ${where}`, async () => {
    for (const store of [towns, lookingUp(towns).store]) {
      assert.equal((await rowsOf(store, where, 50_000)).length, rows);
    }
  });
}

/** hub has 990 people, of whom `crowd` share a city, and who each know two. */
const hub = (crowd: number) =>
  new MemoryStore(
    range(990, (index) => [
      quad(
        iri(`u${index}`),
        iri("city"),
        iri(index < crowd ? "hub" : `c${index}`),
      ),
      ...range(2, (more) =>
        quad(
          iri(`u${index}`),
          iri("knows"),
          iri(`u${(index * 7 + more * 13 + 1) % 990}`),
        ),
      ),
    ]).flat(),
  );

test("an unusually common term does not multiply the rows either", async () => {
  const pairs = "?a :city ?c . ?b :city ?c . ?a :knows ?b";
  const triples = `${pairs} . ?d :city ?c . ?b :knows ?d`;
  for (const [crowd, where, maxRows] of [
    [480, pairs, 4000],
    [300, triples, 100_000],
  ] as const) {
    const memory = hub(crowd);
    const expected = (await rowsOf(memory, where, maxRows)).sort();
    const found = await rowsOf(lookingUp(memory).store, where, maxRows);
    assert.deepEqual(found.sort(), expected);
  }
});

test("finding out what to look up takes no rows of the limit", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri(`s${index}`), iri("p"), iri("o"))),
    ...range(5, (index) => quad(iri("a"), iri("k"), iri(`s${index}`))),
  ]);
  const where = ":a :k ?x . ?x :p ?o";
  assert.equal((await rowsOf(lookingUp(memory).store, where, 10)).length, 5);
});

test("patterns that read the same share one full read", async () => {
  const { store, reads } = lookingUp(towns);
  await rowsOf(store, "?x :knows ?y . ?y :knows ?z");
  assert.equal(reads.length, 2);
});

test("patterns that need the same quads share one lookup", async () => {
  const count = 1500;
  const memory = new MemoryStore([
    quad(iri("h"), iri("is"), iri("T")),
    ...range(count, (index) => [
      quad(iri(`x${index}`), iri("type"), iri(index % 2 ? "T" : "U")),
      quad(iri(`x${index}`), iri("next"), iri(`x${index + 2}`)),
    ]).flat(),
  ]);
  const { store, reads } = lookingUp(memory);
  const where = `:h :is ?t . ?a :type ?t . ?b :type ?t . ?c :type ?t .
    ?a :next ?b . ?b :next ?c`;
  assert.equal((await rowsOf(store, where)).length, count / 2 - 2);
  // The starts, one lookup for the three types, and one for both steps.
  assert.deepEqual(reads, [1, count, count, count / 2, count / 2]);
});

test("a lookup is not shared with a pattern that needs other terms", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) =>
      quad(iri(`x${index}`), iri("name"), iri(`n${index}`)),
    ),
    quad(iri("a"), iri("likes"), iri("x1")),
    quad(iri("a"), iri("likes"), iri("x2")),
    quad(iri("a"), iri("knows"), iri("x2")),
    quad(iri("a"), iri("knows"), iri("x3")),
  ]);
  const { store, reads } = lookingUp(memory);
  const where = ":a :likes ?x . :a :knows ?y . ?x :name ?n . ?y :name ?m";
  assert.equal((await rowsOf(store, where)).length, 4);
  assert.deepEqual(reads, [2, 2, 1500, 2, 2]);
});

test("one short pattern narrows another before a lookup", async () => {
  const memory = new MemoryStore([
    ...range(500, (index) =>
      quad(iri(`a${index}`), iri("likes"), iri(`c${index}`)),
    ),
    ...range(2000, (index) =>
      quad(iri(`c${index}`), iri("name"), iri(`n${index}`)),
    ),
    quad(iri("me"), iri("knows"), iri("a1")),
    quad(iri("me"), iri("knows"), iri("a2")),
  ]);
  const { store, reads } = lookingUp(memory);
  const where = "?a :likes ?c . :me :knows ?a . ?c :name ?n";
  assert.equal((await rowsOf(store, where)).length, 2);
  assert.deepEqual(reads, [500, 2, 2000, 2]);
  // Without a match for one pattern, there is nothing more to read.
  reads.length = 0;
  assert.deepEqual(await rowsOf(store, ":me :likes ?c . ?c :name ?n"), []);
  assert.deepEqual(reads, [0, 2000]);
});

test("a lookup leaves out quads of another graph", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri(`s${index}`), iri("p"), iri("o"))),
    quad(iri("a"), iri("k"), iri("s1")),
    quad(iri("a"), iri("k"), iri("s1"), iri("g")),
    quad(iri("s1"), iri("p"), iri("secret"), iri("g")),
  ]);
  const where = ":a :k ?x . ?x :p ?o";
  const [row, ...others] = await rowsOf(lookingUp(memory, true).store, where);
  assert.ok(row.includes("http://e/o"));
  assert.deepEqual(others, []);
});

test("a lookup leaves out quads with another predicate or object", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri(`s${index}`), iri("p"), iri("o"))),
    ...range(20, (index) => quad(iri("a"), iri("k"), iri(`x${index}`))),
    quad(iri("x1"), iri("p"), iri("o")),
    quad(iri("x2"), iri("p"), iri("wrong")),
    quad(iri("x3"), iri("wrong"), iri("o")),
  ]);
  const { store } = lookingUp(memory);
  // This store gives all that it holds about the subjects.
  store.matchAny = (subjects) =>
    new MemoryStream(
      subjects!.flatMap((subject) =>
        memory.getQuads(subject, null, null, null),
      ),
    );
  const rows = await rowsOf(store, ":a :k ?x . ?x :p :o");
  assert.equal(rows.length, 1);
  assert.ok(rows[0].includes("http://e/x1"));
});

test("short patterns of a graph take no extra read", async () => {
  const memory = new MemoryStore([
    quad(iri("a"), iri("k"), iri("b"), iri("g")),
    quad(iri("b"), iri("p"), iri("c"), iri("g")),
  ]);
  const { store, reads } = lookingUp(memory);
  const rows = await rowsOf(store, "GRAPH :g { :a :k ?x . ?x :p ?o }");
  assert.equal(rows.length, 1);
  assert.deepEqual(reads, [1, 1]);
});

test("no stream is opened once a limit is reached", async () => {
  const limits = {
    countScan: () => {
      throw new Error("limit");
    },
  } as unknown as ExecutionLimits;
  let opened = false;
  const store: RdfSource<RdfQuad> & MatchAnyHook = {
    match: () => new MemoryStream([]),
    matchAny: () => {
      opened = true;
      return new MemoryStream([]);
    },
  };
  const variable = DataFactory.variable("o");
  const start = {
    pattern: {
      subject: DataFactory.variable("s"),
      predicate: iri("p"),
      object: variable,
    },
    key: "",
    entry: null,
    size: null,
  };
  const lookup: Lookup = { position: "subject", terms: [iri("a")] };
  await assert.rejects(lookUpPattern(store, start, lookup, limits), /limit/);
  assert.equal(opened, false);
});
