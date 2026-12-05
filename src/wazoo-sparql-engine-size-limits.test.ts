import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rejected } from "../test/thrown.ts";

/** TEXT is a long text, and TAG a language tag with many parts. */
const TEXT = "x".repeat(20_000);
const TAG = `en${"-abcdefgh".repeat(900)}`;

/** list joins what `part` gives for 0 up to `count`. */
const list = (count: number, part: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => part(index)).join(" ");

/** DATA has 30 numbers under :p, one long text and one long language tag. */
const DATA = `@prefix : <urn:> . ${list(30, (i) => `:s${i} :p ${i} .`)}
  :a :text "${TEXT}" . :a :tag "a"@${TAG} .`;

const THIRTY = "?s :p ?o";
const NINETY = "{ ?s :p ?o VALUES ?v { 1 2 3 } }";
const NINE_HUNDRED = "{ ?s :p ?o } { ?x :p ?y }";

/**
 * CASES pairs each query with a maxRows that its rows alone do not reach. What
 * the rows hold, or the work to build them, does.
 */
const CASES: [name: string, query: string, maxRows: number][] = [
  [
    "wide rows",
    `SELECT * { VALUES (${list(20, (i) => `?v${i}`)}) { (${list(20, () => "1")}) } ${NINE_HUNDRED} }`,
    2000,
  ],
  [
    "projected expressions",
    `SELECT ${list(10, (i) => `(?o + ${i} AS ?v${i})`)} { ${NINE_HUNDRED} }`,
    1000,
  ],
  ["text in a result", `SELECT ?t { ?a :text ?t . ${NINETY} }`, 350],
  [
    "text in DISTINCT",
    `SELECT DISTINCT ?t ?o { ?a :text ?t . ${THIRTY} }`,
    100,
  ],
  [
    "text in COUNT DISTINCT",
    `SELECT (COUNT(DISTINCT *) AS ?n) { ?a :text ?t . ${THIRTY} }`,
    100,
  ],
  [
    "text in GROUP BY",
    `SELECT ?o { ?a :text ?t . ${THIRTY} } GROUP BY ?t ?o`,
    100,
  ],
  [
    "text in GROUP_CONCAT",
    `SELECT (GROUP_CONCAT(?t) AS ?n) { ?a :text ?t . ${THIRTY} }`,
    100,
  ],
  [
    "text in CONSTRUCT",
    `CONSTRUCT { ?s :copy ?t } WHERE { ?a :text ?t . ${THIRTY} }`,
    100,
  ],
  ["text from CONCAT", "SELECT (CONCAT(?t,?t,?t,?t) AS ?u) { ?a :text ?t }", 9],
  [
    "text from REPLACE",
    'SELECT (REPLACE(?t, "x", "$0$0$0$0") AS ?u) { ?a :text ?t }',
    9,
  ],
  [
    "text inside another function",
    "SELECT * { ?a :text ?t FILTER(STRLEN(CONCAT(?t,?t,?t,?t)) > 1) }",
    9,
  ],
  [
    "language tags",
    `SELECT (COUNT(?u) AS ?n) { ?a :tag ?t . ${NINETY} BIND(STRLANG("b", LANG(?t)) AS ?u) }`,
    350,
  ],
  [
    "triple terms",
    `SELECT (COUNT(?u) AS ?n) { ?a :text ?t . ${THIRTY} BIND(TRIPLE(?s, :q, ?t) AS ?u) }`,
    100,
  ],
  [
    "the work of a hash",
    `SELECT (COUNT(*) AS ?n) { ?a :text ?t . ${THIRTY} FILTER(SHA512(?t) != ?o) }`,
    100,
  ],
];

for (const [name, text, maxRows] of CASES) {
  test(`maxRows - makes room for ${name}`, async () => {
    const store = new MemoryStore(parseTurtleQuads(DATA));
    const engine = new WazooSparqlEngine({ store });
    const query = `PREFIX : <urn:> ${text}`;
    const error = await rejected(
      () => engine.execute({ query, maxRows }),
      SparqlLimitError,
    );
    assert.equal(error.kind, "rows");
    assert.equal(error.limit, maxRows);
    const unlimited = await engine.execute({ query });
    const limited = await engine.execute({ query, maxRows: 100_000 });
    assert.equal(JSON.stringify(limited), JSON.stringify(unlimited));
  });
}
