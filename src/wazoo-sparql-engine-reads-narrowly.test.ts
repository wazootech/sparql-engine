import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * A store can say with readsNarrowly() that many narrow reads cost it more than
 * one of everything (issue #432). EXISTS then makes that one read.
 */

const PREFIX = "PREFIX : <http://e/> ";
const DATA = `:a :name "A" ; :p 1 ; :q :b . :b :q :c .
  GRAPH :g { :a :p 2 } GRAPH :h { :b :p 3 }`;
const WHOLE = "? ? ? ?";
const NAME = ":a :name ? default";

type Answer = () => Promise<boolean>;

const short = (term: RdfTerm | null | undefined): string => {
  if (!term) return "?";
  if (term.termType === "DefaultGraph") return "default";
  return term.value.replace(/^http.*(\/|#)/, ":");
};

/** asked makes a store that gives this answer, and lists its reads and asks. */
async function asked(
  answer?: Answer,
  { data = DATA, version }: { data?: string; version?: number } = {},
) {
  const inner = new MemoryStore();
  const setup = new WazooSparqlEngine({ store: inner });
  await setup.execute({ query: `${PREFIX}INSERT DATA { ${data} }` });
  const reads: string[] = [];
  const asks: unknown[] = [];
  const store = {
    version,
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      reads.push([0, 1, 2, 3].map((index) => short(terms[index])).join(" "));
      return inner.match(...terms);
    },
    ...(answer && {
      readsNarrowly() {
        asks.push(this);
        return answer();
      },
    }),
  };
  const engine = new WazooSparqlEngine({
    store: store as unknown as RdfStore,
  });
  const rows = async (query: string, signal?: AbortSignal) => {
    const result = await engine.execute({ query: PREFIX + query, signal });
    assert.ok(result.kind === "select");
    return result.data.results.bindings.length;
  };
  return { asks, reads, rows, store };
}

const no: Answer = () => Promise.resolve(false);
const yes: Answer = () => Promise.resolve(true);
const inside = (pattern: string) =>
  `SELECT * { :a :name ?n FILTER EXISTS { ${pattern} } }`;
const SUBQUERY = "{ SELECT ?x (EXISTS { ?x :p ?y } AS ?e) { ?x :p ?t } }";

/** Queries with an EXISTS that reads, their rows and their other reads. */
const queries: [query: string, rows: number, others: string[]][] = [
  [inside(":a :p 1"), 1, [NAME]],
  [inside(":a :p 1 . :a :q :b . :b :q :c"), 1, [NAME]],
  [inside(":a ?p :b . ?x :p 1 . :b :q ?y"), 1, [NAME]],
  [inside("GRAPH :g { :a :p ?y }"), 1, [NAME]],
  [
    `SELECT * { :a :name ?n FILTER NOT EXISTS { :a :p 7 }
      { FILTER EXISTS { :a :q ?y } } { { FILTER EXISTS { :b :q ?y } } } }`,
    1,
    [NAME],
  ],
  [
    `SELECT (EXISTS { :a :p 1 } AS ?e) { :a :name ?n FILTER EXISTS { :a :q :b } }
      ORDER BY (EXISTS { :b :q :c })`,
    1,
    [NAME],
  ],
  [`SELECT * { :a :name ?n ${SUBQUERY} }`, 1, [NAME, "? :p ? default"]],
  // GRAPH ?g itself lists the graphs with a whole read.
  [
    `SELECT * { GRAPH ?g { ${SUBQUERY} } }`,
    2,
    [WHOLE, "? :p ? :g", "? :p ? :h"],
  ],
];

for (const [query, count, others] of queries) {
  test(`readsNarrowly - false reads once: ${query}`, async () => {
    const { asks, reads, rows, store } = await asked(no);
    assert.equal(await rows(query), count);
    assert.deepEqual(reads.sort(), [...others, WHOLE].sort());
    assert.deepEqual(asks, [store]);
  });

  test(`readsNarrowly - true changes nothing: ${query}`, async () => {
    const narrow = await asked(yes);
    const silent = await asked();
    assert.equal(await narrow.rows(query), count);
    assert.equal(await silent.rows(query), count);
    assert.deepEqual(narrow.reads, silent.reads);
    assert.equal(narrow.asks.length, 1);
  });
}

test("readsNarrowly - is not asked when EXISTS reads nothing", async () => {
  const { asks, reads, rows } = await asked(no, { data: ':a :name "A"' });
  await rows("SELECT * { :a :name ?n }");
  await rows(inside("VALUES ?v { 1 }"));
  assert.deepEqual(reads.splice(0), [NAME, NAME]);
  await rows(`SELECT * { GRAPH ?g { ${SUBQUERY} } }`);
  assert.deepEqual(reads, [WHOLE]);
  assert.equal(asks.length, 0);
});

const failures: [string, () => unknown][] = [
  ["rejects", () => Promise.reject(new Error("down"))],
  [
    "throws",
    () => {
      throw new Error("down");
    },
  ],
  ["gives no boolean", () => Promise.resolve("true")],
];
for (const [name, answer] of failures) {
  test(`readsNarrowly - a store that ${name} is read once`, async () => {
    const { asks, reads, rows } = await asked(answer as Answer);
    assert.equal(await rows(inside(":a :p 1 . :a :q :b")), 1);
    assert.equal(await rows(inside(":a :p 7")), 0);
    assert.deepEqual(reads, [WHOLE, NAME, WHOLE, NAME]);
    assert.equal(asks.length, 2);
  });
}

test("readsNarrowly - a version keeps the answer and the read", async () => {
  const { asks, reads, rows, store } = await asked(no, { version: 1 });
  const once = [inside(":a :p 1"), inside(":a :q :b"), inside(":a :p 7")];
  for (const query of once) await rows(query);
  assert.equal(reads.filter((read) => read === WHOLE).length, 1);
  store.version = 2;
  await rows(once[0]);
  assert.equal(reads.filter((read) => read === WHOLE).length, 2);
  assert.equal(asks.length, 2);
});

test("readsNarrowly - concurrent requests each ask", async () => {
  const { asks, reads, rows } = await asked(no, { version: 1 });
  const query = `SELECT * { { FILTER EXISTS { :a :p 1 } }
    ${SUBQUERY} { FILTER EXISTS { :a :q :b } } }`;
  assert.deepEqual(await Promise.all([rows(query), rows(query)]), [1, 1]);
  assert.equal(reads.filter((read) => read === WHOLE).length, 2);
  assert.equal(asks.length, 2);
  await rows(inside(":b :q :c"));
  assert.equal(asks.length, 2);
});

test("readsNarrowly - an answer that never comes blocks one request", async () => {
  const answers = [() => new Promise<boolean>(() => {}), yes];
  const { asks, reads, rows } = await asked(() => answers[asks.length - 1](), {
    version: 1,
  });
  const stop = new AbortController();
  const stuck = rows(inside(":a :p 1"), stop.signal);
  assert.equal(await rows(inside(":a :p 1")), 1);
  stop.abort();
  await assert.rejects(stuck);
  assert.equal(await rows(inside(":a :q :b")), 1);
  assert.equal(asks.length, 2);
  assert.ok(!reads.includes(WHOLE));
});

test("readsNarrowly - an answer for an older version is not kept", async () => {
  const release: ((narrow: boolean) => void)[] = [];
  const { asks, rows, store } = await asked(
    () => new Promise((resolve) => void release.push(resolve)),
    { version: 1 },
  );
  const start = async (query: string) => {
    const count = rows(query);
    await new Promise((resolve) => setTimeout(resolve));
    return { count };
  };
  const older = await start(inside(":a :p 1"));
  store.version = 2;
  const newer = await start(inside(":a :p 1"));
  release[0](true);
  assert.equal(await older.count, 1);
  const last = await start(inside(":a :q :b"));
  assert.equal(asks.length, 3);
  release[1](false);
  release[2](false);
  assert.deepEqual([await newer.count, await last.count], [1, 1]);
});

test("readsNarrowly - a read after the version changed is kept", async () => {
  const made = await asked(
    () => {
      made.store.version = 2;
      return no();
    },
    { version: 1 },
  );
  const query = "SELECT * { FILTER EXISTS { :a :p 1 } }";
  assert.equal(await made.rows(query), 1);
  assert.equal(await made.rows(query), 1);
  assert.deepEqual(made.reads, [WHOLE]);
});

test("readsNarrowly - an aborted request reads nothing more", async () => {
  const stop = new AbortController();
  const { reads, rows } = await asked(() => {
    stop.abort();
    return Promise.resolve(false);
  });
  await assert.rejects(rows(inside(":a :p 1"), stop.signal));
  assert.deepEqual(reads, []);
});

test("readsNarrowly - false waits for a WHERE clause that may fail", async () => {
  const { reads, rows } = await asked(no);
  const service = "SERVICE :none { ?s ?p ?o }";
  for (const query of [
    `SELECT (EXISTS { :a :p 1 } AS ?e) { ${service} }`,
    `SELECT * { ${service} ${SUBQUERY} }`,
  ]) {
    await assert.rejects(rows(query));
  }
  assert.deepEqual(reads, []);
});
