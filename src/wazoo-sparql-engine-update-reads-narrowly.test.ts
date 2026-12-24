import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { MemoryTransaction } from "@/store/memory-transaction.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * An update of several operations reads the store through a view that holds the
 * changes so far. The answer of readsNarrowly() must reach it (issue #432).
 */

const PREFIX = "PREFIX : <http://e/> ";
const DATA = ':a :name "A" ; :p 1 ; :q :b . GRAPH :g { :a :name "G" }';

type Answer = () => Promise<boolean>;

/** CountingStore counts its reads. A full one names no subject and no object. */
class CountingStore {
  public calls = 0;
  public full = 0;
  public asks = 0;
  public version?: number;
  readonly #inner: MemoryStore;

  public constructor(inner: MemoryStore) {
    this.#inner = inner;
  }

  public match(...terms: (RdfTerm | null | undefined)[]) {
    this.calls++;
    if (!terms[0] && !terms[2]) this.full++;
    return this.#inner.match(...terms);
  }
}

/** AnsweringStore has the method on its class, and needs `this` for it. */
class AnsweringStore extends CountingStore {
  readonly #answer: Answer;

  public constructor(inner: MemoryStore, answer: Answer) {
    super(inner);
    this.#answer = answer;
  }

  public readsNarrowly(): Promise<boolean> {
    this.asks++;
    return this.#answer();
  }
}

/** open makes an engine on a store that gives this answer, if any. */
async function open(answer?: Answer) {
  const inner = new MemoryStore();
  const setup = new WazooSparqlEngine({ store: inner });
  await setup.execute({ query: `${PREFIX}INSERT DATA { ${DATA} }` });
  const store =
    answer === undefined
      ? new CountingStore(inner)
      : new AnsweringStore(inner, answer);
  const engine = new WazooSparqlEngine({
    store: store as unknown as RdfStore,
    createTransaction: () => {
      const changes = new MemoryTransaction(inner);
      return {
        add: (item: RdfQuad) => changes.add(item),
        delete: (item: RdfQuad) => changes.delete(item),
        commit: () => Promise.resolve(changes.commit()),
        rollback: () => {},
      };
    },
  });
  return { engine, inner, store };
}

/** update runs the operations and gives the reads and the resulting size. */
async function update(operations: string[], answer?: Answer) {
  const { engine, inner, store } = await open(answer);
  await engine.execute({ query: PREFIX + operations.join(" ; ") });
  const { calls, full, asks } = store;
  return { calls, full, asks, size: inner.size };
}

/** Five missing triples: five narrow reads, or one full read. */
const MISSING = Array.from(
  { length: 5 },
  (_, index) => `NOT EXISTS { :a :missing ${index} }`,
).join(" && ");
const insert = (name: string) =>
  `INSERT { :a :new ${name} } WHERE { :a :name ?n FILTER(${MISSING}) }`;
const DELETE_DATA = "DELETE DATA { :a :new :none }";
const WITH = `WITH :g ${insert(":w")}`;
/** This one holds only if it sees the insert before it. */
const LATER =
  "INSERT { :a :new :later } WHERE { :a :name ?n FILTER EXISTS { :a :new :one } }";

/** Updates, how many operations read for EXISTS, and what they add. */
const updates: [string, string[], reading: number, added: number][] = [
  ["one INSERT", [insert(":one")], 1, 1],
  ["INSERT DATA, INSERT", ["INSERT DATA { :n :p 1 }", insert(":one")], 1, 2],
  ["DELETE DATA, INSERT", [DELETE_DATA, insert(":one")], 1, 1],
  ["two INSERTs", [insert(":one"), insert(":two")], 2, 2],
  ["WITH", [DELETE_DATA, WITH], 1, 1],
  ["three operations", [DELETE_DATA, insert(":one"), insert(":two")], 2, 2],
  ["a later EXISTS", [DELETE_DATA, insert(":one"), LATER], 2, 2],
];

const down: Answer = () => Promise.reject(new Error("down"));
const answers: [string, Answer][] = [
  ["false", () => Promise.resolve(false)],
  ["a rejection", down],
];

for (const [name, operations, reading, added] of updates) {
  for (const [given, answer] of answers) {
    test(`readsNarrowly - ${given} in an update: ${name}`, async () => {
      const made = await update(operations, answer);
      // Each reading operation makes one read for its WHERE and one full read.
      assert.deepEqual(made, {
        calls: 2 * reading,
        full: reading,
        asks: reading,
        size: 4 + added,
      });
    });
  }

  test(`readsNarrowly - true in an update changes nothing: ${name}`, async () => {
    const { asks, ...made } = await update(operations, () =>
      Promise.resolve(true),
    );
    const { asks: none, ...silent } = await update(operations);
    assert.deepEqual(made, silent);
    assert.deepEqual([asks, none], [reading, 0]);
    assert.equal(silent.full, 0);
    assert.ok(silent.calls > 2 * reading);
  });
}

test("readsNarrowly - an update without EXISTS does not ask", async () => {
  const made = await update(
    [DELETE_DATA, "INSERT { :a :new ?n } WHERE { :a :name ?n }"],
    down,
  );
  assert.deepEqual(made, { calls: 1, full: 0, asks: 0, size: 5 });
});

test("readsNarrowly - one operation uses what a version keeps", async () => {
  const { engine, store } = await open(() => Promise.resolve(false));
  store.version = 1;
  const query = `${PREFIX}INSERT { :a :new 1 } WHERE { :a :p 1 FILTER EXISTS { :a :p 7 } }`;
  await engine.execute({ query });
  await engine.execute({ query });
  assert.deepEqual([store.calls, store.full, store.asks], [3, 1, 1]);
});
