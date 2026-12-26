import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import {
  people,
  short,
} from "@/wazoo-sparql-engine-join-lookups-test-helpers.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * What a join reads from a store with matchAny(), like D1 (issue #411). Every
 * read is listed with the quads it gave, so a wider or repeated one fails here.
 */

const large = new MemoryStore(people(6000));
const small = new MemoryStore(people(999));

const list = (terms: RdfTerm[] | null): string =>
  terms === null || terms.length === 1
    ? short(terms && terms[0])
    : `[${terms.length}]`;

/** StreamWithLimit counts the quads that are taken before the stream is closed. */
class StreamWithLimit extends MemoryStream {
  public constructor(
    quads: RdfQuad[],
    private readonly closed: () => void,
  ) {
    super(quads);
  }
  public destroy(): void {
    this.closed();
  }
}

interface Counted {
  reads: string[];
  run(query: string): Promise<number>;
}

/** counted lists the reads of a store. `accepts` is false for one that declines. */
function counted(memory: MemoryStore, accepts?: boolean): Counted {
  const reads: string[] = [];
  const note = (name: string, quads: RdfQuad[]): MemoryStream => {
    const index = reads.push(`${name} ${quads.length}`) - 1;
    return new StreamWithLimit(quads, () => {
      reads[index] = `${name} stopped`;
    });
  };
  const store = {
    match: (...terms: (RdfTerm | null)[]) =>
      note(
        `match ${terms.slice(0, 3).map(short).join(" ")}`,
        memory.getQuads(...terms),
      ),
    ...(accepts !== undefined && {
      matchAny: (
        subjects: RdfTerm[] | null,
        predicate: RdfTerm | null,
        objects: RdfTerm[] | null,
        graph: RdfTerm | null,
      ) => {
        const name = [list(subjects), short(predicate), list(objects)];
        if (!accepts) {
          reads.push(`declined ${name.join(" ")}`);
          return null;
        }
        const quads = (subjects ?? [null]).flatMap((subject) =>
          (objects ?? [null]).flatMap((object) =>
            memory.getQuads(subject, predicate, object, graph),
          ),
        );
        return note(`matchAny ${name.join(" ")}`, quads);
      },
    }),
  } as unknown as RdfStore;
  const engine = new WazooSparqlEngine({ store });
  return {
    reads,
    run: async (query) => {
      const result = await engine.execute({
        query: `PREFIX : <http://e/> ${query}`,
      });
      assert.ok(result.kind === "select");
      return result.data.results.bindings.length;
    },
  };
}

/** pairs says that each of some people could know p7. */
const pairs = (count: number): string =>
  Array.from({ length: count }, (_, index) => `(:p${index} :p7)`).join(" ");

/** A query's name, text, rows and reads. The first reads run together. */
const cases: [name: string, query: string, rows: number, reads: string[]][] = [
  [
    "a known subject leads to its neighbor",
    "SELECT * { ?b :name ?n . :p7 :knows ?b }",
    1,
    ["match ? name ? stopped", "match p7 knows ? 1", "matchAny p49 name ? 1"],
  ],
  [
    "each pattern is looked up for the same subjects",
    "SELECT * { ?s :knows :p7 ; :name ?n ; :team ?t }",
    6,
    [
      "match ? knows p7 6",
      "match ? name ? stopped",
      "match ? team ? stopped",
      "matchAny [6] name ? 6",
      "matchAny [6] team ? 6",
    ],
  ],
  [
    "an object is looked up too",
    "SELECT * { :p7 :name ?n ; :team ?t . ?s :team ?t }",
    120,
    [
      "match p7 name ? 1",
      "match p7 team ? 1",
      "match ? team ? stopped",
      "matchAny ? team team7 120",
    ],
  ],
  [
    "a constant object stays in the lookup",
    "SELECT * { ?s :team :team3 ; a :Person }",
    120,
    [
      "match ? team team3 120",
      "match ? type Person stopped",
      "matchAny [120] type Person 120",
    ],
  ],
  [
    "one read serves patterns with the same constants",
    "SELECT * { :p7 :knows ?b . ?b :name ?n . ?c :name ?n }",
    1,
    [
      "match p7 knows ? 1",
      "match ? name ? stopped",
      "matchAny p49 name ? 1",
      "matchAny ? name N49 1",
    ],
  ],
  [
    "nothing is looked up once there are no solutions",
    "SELECT * { :nobody :knows ?b . ?b :name ?n }",
    0,
    ["match nobody knows ? 0", "match ? name ? stopped"],
  ],
  [
    "nothing else is read on either once there are no solutions",
    "SELECT * { :nobody :knows ?b . ?x :name ?n }",
    0,
    ["match nobody knows ? 0", "match ? name ? stopped"],
  ],
  [
    "a literal is never looked up as a subject",
    "SELECT * { :p7 :name ?n . ?n :team ?t }",
    0,
    ["match p7 name ? 1", "match ? team ? stopped"],
  ],
  [
    "a pattern that nothing narrows is read in full",
    "SELECT * { ?s a :Person ; :name ?n }",
    6000,
    ["match ? type Person 6000", "match ? name ? 6000"],
  ],
  [
    "patterns that nothing narrows are read on until one ends",
    "SELECT * { ?s a :Person . ?s ?p :call . ?s :on :call }",
    1500,
    [
      "match ? type Person stopped",
      "match ? ? call 1500",
      "match ? on call 1500",
      "matchAny [1500] type Person 1500",
    ],
  ],
  [
    "the pattern with the cheapest known terms is next",
    "SELECT * { ?s :name ?n ; :knows :p7 . ?x :team ?t . :p7 :team ?t }",
    720,
    [
      "match ? name ? stopped",
      "match ? knows p7 6",
      "match ? team ? stopped",
      "match p7 team ? 1",
      "matchAny [6] name ? 6",
      "matchAny ? team team7 120",
    ],
  ],
  [
    "lookups by subject run together",
    `SELECT * { VALUES (?a ?b) { (:p1 :p3) (:p2 :p3) } ?a :name ?n . ?b :team ?t }`,
    2,
    [
      "match ? name ? stopped",
      "match ? team ? stopped",
      "matchAny [2] name ? 2",
      "matchAny p3 team ? 1",
    ],
  ],
  [
    "the terms with fewer quads in the first 1,000 are looked up",
    `SELECT * { VALUES (?s ?k) { ${pairs(9)} } ?s :knows ?k ; :name ?n }`,
    1,
    [
      "match ? knows ? stopped",
      "match ? name ? stopped",
      "matchAny [9] name ? 9",
      "matchAny ? knows p7 6",
    ],
  ],
  [
    "a lookup by object waits for one that shows better terms",
    "SELECT * { :p7 :team ?t ; :knows ?s . ?s :team ?t ; :name ?n . ?x :team ?t }",
    0,
    [
      "match p7 team ? 1",
      "match p7 knows ? 1",
      "match ? team ? stopped",
      "match ? name ? stopped",
      "matchAny p49 team ? 1",
      "matchAny p49 name ? 1",
    ],
  ],
  [
    "earlier solutions narrow a block",
    "SELECT * { VALUES ?s { :p1 :p2 } ?s :name ?n ; :team ?t }",
    2,
    [
      "match ? name ? stopped",
      "match ? team ? stopped",
      "matchAny [2] name ? 2",
      "matchAny [2] team ? 2",
    ],
  ],
];

for (const [name, query, rows, reads] of cases) {
  test(`matchAny: ${name}`, async () => {
    const store = counted(large, true);
    assert.equal(await store.run(query), rows);
    assert.deepEqual(store.reads, reads);
    assert.equal(await counted(large).run(query), rows);
    const memory = new WazooSparqlEngine({ store: large });
    const result = await memory.execute({
      query: `PREFIX : <http://e/> ${query}`,
    });
    assert.ok(result.kind === "select");
    assert.equal(result.data.results.bindings.length, rows);
  });
}

const JOIN = "SELECT * { ?s :team :team3 ; :name ?n }";

test("a join of patterns under 1,000 quads reads the same with matchAny", async () => {
  const store = counted(small, true);
  assert.equal(await store.run(JOIN), 20);
  assert.deepEqual(store.reads, [
    "match ? team team3 20",
    "match ? name ? 999",
  ]);
});

test("a store without matchAny is read as before", async () => {
  const store = counted(large);
  assert.equal(await store.run(JOIN), 120);
  assert.deepEqual(store.reads, [
    "match ? team team3 120",
    "match ? name ? 6000",
  ]);
});

test("a pattern of 1,000 quads is long", async () => {
  const store = counted(new MemoryStore(people(1000)), true);
  assert.equal(await store.run(JOIN), 20);
  assert.equal(store.reads[2], "matchAny [20] name ? 20");
});

test("a store can decline a lookup", async () => {
  const store = counted(large, false);
  assert.equal(await store.run(JOIN), 120);
  assert.deepEqual(store.reads, [
    "match ? team team3 120",
    "match ? name ? 6000",
    "declined [120] name ?",
  ]);
});

test("more than 5,000 terms are not looked up", async () => {
  // None of them is in the first 1,000 quads of a pattern.
  const query = (count: number) =>
    `SELECT * { VALUES ?s { ${Array.from({ length: count }, (_, index) => `:p${999 + index}`).join(" ")} } ?s :name ?n ; :team ?t }`;
  const at = counted(large, true);
  await at.run(query(5000));
  assert.deepEqual(at.reads.slice(2), [
    "matchAny [5000] name ? 5000",
    "matchAny [5000] team ? 5000",
  ]);
  const over = counted(large, true);
  await over.run(query(5001));
  assert.deepEqual(over.reads, ["match ? name ? 6000", "match ? team ? 6000"]);
});
