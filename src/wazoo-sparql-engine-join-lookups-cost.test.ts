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

test("patterns that read the same share one full read", async () => {
  const { store, reads } = lookingUp(towns);
  await rowsOf(store, "?x :knows ?y . ?y :knows ?z");
  assert.equal(reads.length, 2);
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
