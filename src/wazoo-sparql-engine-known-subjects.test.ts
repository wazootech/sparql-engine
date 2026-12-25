import { MAX_KNOWN_SUBJECTS } from "@/evaluator/known-subjects.ts";
import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * OPTIONAL and UNION read a pattern once for each subject that is already known
 * when there are few, and not every fact with its predicate (issue #439).
 */

const { literal, namedNode, quad } = DataFactory;
const PREFIX = "PREFIX : <http://e/> ";
const DATA = `:a :in :list ; :name "A" . :b :in :list ; :name "B1", "B2" .
  _:n :in :list ; :name "N" . :other :name "O" ; :old "Old" . :b :old "Old B" .
  :a :next :other . :b :next 5 . :a :says <<( :a :b :c )>> .
  GRAPH :g { :a :in :list ; :name "GA" . :other :name "GO" }`;

const short = (term: RdfTerm | null | undefined): string => {
  if (!term) return "?";
  if (term.termType === "DefaultGraph") return "";
  if (term.termType === "BlankNode") return "_:";
  // The value of a triple term in a row is an object.
  return String(term.value).replace(/^http.*(\/|#)/, ":");
};

/** counted makes an engine that lists its reads, the facts they give and asks. */
async function counted(data = DATA, answer?: () => Promise<boolean>) {
  const memory = new MemoryStore();
  const setup = new WazooSparqlEngine({ store: memory });
  await setup.execute({ query: `${PREFIX}INSERT DATA { ${data} }` });
  const made = { memory, reads: [] as string[], facts: 0, asks: 0 };
  const store = {
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      made.reads.push(terms.map(short).join(" ").trim());
      const [subject, predicate, object, graph] = terms;
      made.facts += memory.countQuads(subject, predicate, object, graph);
      return memory.match(...terms);
    },
    ...(answer && {
      readsNarrowly() {
        made.asks++;
        return answer();
      },
    }),
  };
  const engine = new WazooSparqlEngine({ store: store as unknown as RdfStore });
  const rows = async (query: string, maxRows?: number) => {
    const result = await engine.execute({ query: PREFIX + query, maxRows });
    assert.ok(result.kind === "select");
    return result.data.results.bindings.map((row) =>
      Object.keys(row)
        .sort()
        .map((name) => {
          const { type, value } = row[name];
          const termType = type === "bnode" ? "BlankNode" : "Literal";
          return `${name}=${short({ termType, value } as RdfTerm)}`;
        })
        .join(" "),
    );
  };
  return Object.assign(made, { rows });
}

const LIST = "? :in :list";
const ITEMS = "?i :in :list";
const NAMES = [":a :name ?", ":b :name ?", "_: :name ?"];

/** What each query reads after the list, and how many rows it gives. */
const cases: [title: string, query: string, count: number, reads: string[]][] =
  [
    ["OPTIONAL", `${ITEMS} OPTIONAL { ?i :name ?n }`, 4, [LIST, ...NAMES]],
    [
      "a filter on the outer solution",
      `${ITEMS} OPTIONAL { ?i :name ?n FILTER(?i = :a) }`,
      3,
      [LIST, ...NAMES],
    ],
    [
      "each pattern of a block",
      `${ITEMS} OPTIONAL { ?i :name ?n ; :old ?o . ?x :next ?y }`,
      6,
      [
        LIST,
        ...NAMES,
        ...NAMES.map((read) => read.replace("name", "old")),
        "? :next ?",
      ],
    ],
    [
      "a constant object",
      `${ITEMS} OPTIONAL { ?i :name "A" . ?i :in ?l }`,
      3,
      [
        LIST,
        ...NAMES.map((read) => read.replace("?", "A")),
        ...NAMES.map((read) => read.replace("name", "in")),
      ],
    ],
    [
      "any predicate",
      `${ITEMS} OPTIONAL { ?i ?p ?o FILTER(?p IN (:name, :old)) }`,
      5,
      [LIST, ":a ? ?", ":b ? ?", "_: ? ?"],
    ],
    [
      "the same subject twice",
      "VALUES ?i { :a :a :b } OPTIONAL { ?i :name ?n }",
      4,
      [":a :name ?", ":b :name ?"],
    ],
    [
      "UNION in OPTIONAL",
      `${ITEMS} OPTIONAL { { ?i :name ?n } UNION { ?i :old ?n } }`,
      5,
      [LIST, ...NAMES, ...NAMES.map((read) => read.replace("name", "old"))],
    ],
    [
      "UNION, and a branch that does not name the subject",
      `${ITEMS} { ?i :name ?n } UNION { ?x :old ?n }`,
      4 + 2 * 3,
      [LIST, ...NAMES, "? :old ?"],
    ],
    ["a group", `${ITEMS} { ?i :name ?n }`, 4, [LIST, ...NAMES]],
    [
      "the left side of a nested OPTIONAL, without its literals",
      "VALUES ?i { :a :b } OPTIONAL { ?i :next ?x OPTIONAL { ?x :name ?n } }",
      2,
      [":a :next ?", ":b :next ?", ":other :name ?"],
    ],
    [
      "the left side of a group inside",
      "VALUES ?i { :a :b } OPTIONAL { ?i :next ?x { ?x :name ?n } }",
      2,
      [":a :next ?", ":b :next ?", ":other :name ?"],
    ],
    [
      "two variables that share one read",
      "VALUES (?i ?j) { (:a :b) } OPTIONAL { ?i :name ?m . ?j :name ?n }",
      2,
      [":a :name ?", ":b :name ?"],
    ],
    [
      "no subject that can match",
      "VALUES ?i { 1 } OPTIONAL { ?i :name ?n }",
      1,
      [],
    ],
    [
      "no solutions before it",
      "?i :none ?x OPTIONAL { ?i :name ?n }",
      0,
      ["? :none ?"],
    ],
    [
      "the active graph",
      "GRAPH :g { ?i :in :list OPTIONAL { ?i :name ?n } }",
      1,
      [`${LIST} :g`, ":a :name ? :g"],
    ],
    // These still read every subject.
    [
      "an unbound subject",
      "VALUES ?i { :a UNDEF } OPTIONAL { ?i :name ?n }",
      1 + 5,
      ["? :name ?"],
    ],
    [
      "an outer subject in a nested OPTIONAL",
      "VALUES ?i { :list } OPTIONAL { ?x :old ?o OPTIONAL { ?i :name ?n } }",
      1,
      ["? :old ?", "? :name ?"],
    ],
    [
      "a triple term as subject",
      ":a :says ?i OPTIONAL { ?i :name ?n }",
      1,
      [":a :says ?", "? :name ?"],
    ],
    [
      "a triple term pattern as object",
      "VALUES ?i { :a :b } OPTIONAL { ?i :says <<( ?s :b :c )>> }",
      2,
      ["? :says ?"],
    ],
    [
      "a blank node of the query, which the parser calls e_i",
      "VALUES ?e_i { :a } OPTIONAL { _:i :old ?o }",
      2,
      ["? :old ?"],
    ],
    [
      "GRAPH, MINUS and a subquery",
      `VALUES ?i { :a } OPTIONAL { GRAPH :g { ?i :name ?n } } MINUS { ?i :old ?o }
        OPTIONAL { SELECT ?i { ?i :in ?l } }`,
      1,
      ["? :name ? :g", "? :old ?", "? :in ?"],
    ],
  ];

for (const [title, pattern, count, reads] of cases) {
  test(`known subjects - ${title}`, async () => {
    const query = `SELECT * { ${pattern} }`;
    const narrow = await counted(DATA, () => Promise.resolve(true));
    const rows = await narrow.rows(query);
    assert.equal(rows.length, count);
    assert.deepEqual(narrow.reads.sort(), [...reads].sort());
    const silent = await counted();
    assert.deepEqual(await silent.rows(query), rows);
    assert.deepEqual(silent.reads.sort(), narrow.reads);

    const wide = await counted(DATA, () => Promise.resolve(false));
    assert.deepEqual((await wide.rows(query)).sort(), rows.sort());
    assert.ok(wide.reads.length <= new Set(wide.reads).size);
    assert.ok(!wide.reads.some((read) => /^(:b|_)/.test(read)));
    assert.ok(narrow.asks <= 1 && wide.asks <= 1);
  });
}

/** listOf makes a list of items with a name, and others with only a name. */
async function listOf(items: number, others: number) {
  const made = await counted("");
  const [inList, name] = [namedNode("http://e/in"), namedNode("http://e/name")];
  for (let i = 0; i < items + others; i++) {
    const subject = namedNode(`http://e/s${i}`);
    made.memory.addQuad(quad(subject, name, literal(`${i}`)));
    if (i < items) {
      made.memory.addQuad(quad(subject, inList, namedNode("http://e/list")));
    }
  }
  return made;
}
const NAMED = `SELECT * { ${ITEMS} OPTIONAL { ?i :name ?n } }`;

test("known subjects - unrelated facts cost nothing and fit in the limits", async () => {
  for (const others of [0, 90_000]) {
    const made = await listOf(100, others);
    assert.equal((await made.rows(NAMED, 1000)).length, 100);
    assert.equal(made.reads.length, 101);
    assert.equal(made.facts, 200);
    const engine = new WazooSparqlEngine({ store: made.memory });
    // The snapshot of EXISTS holds every name, and must not be joined.
    const exists = "?n { FILTER EXISTS { :s1 :in ?l } }";
    for (const query of [NAMED, NAMED.replace("?n", exists)]) {
      const maxRows = query === NAMED ? 1000 : 80_000;
      const result = await engine.execute({ query: PREFIX + query, maxRows });
      assert.ok(result.kind === "select");
      assert.equal(result.data.results.bindings.length, 100);
    }
  }
});

test("known subjects - many subjects read as before", async () => {
  const few = await listOf(MAX_KNOWN_SUBJECTS, 10);
  assert.equal((await few.rows(NAMED)).length, MAX_KNOWN_SUBJECTS);
  assert.equal(few.reads.length, 1 + MAX_KNOWN_SUBJECTS);
  const many = await listOf(MAX_KNOWN_SUBJECTS + 1, 10);
  assert.equal((await many.rows(NAMED)).length, MAX_KNOWN_SUBJECTS + 1);
  assert.deepEqual(many.reads, [LIST, "? :name ?"]);
});

test("known subjects - a request makes at most 2,000 such reads", async () => {
  const { reads, rows } = await listOf(100, 10);
  const fields = Array.from({ length: 22 }, () => "OPTIONAL { ?i :name ?n }");
  assert.equal(
    (await rows(`SELECT * { ${ITEMS} ${fields.join(" ")} }`)).length,
    100,
  );
  assert.equal(reads.length, 1 + 2000 + 2);
  assert.equal(reads.filter((read) => read === "? :name ?").length, 2);
});
