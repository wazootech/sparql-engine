import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { SparqlEvaluator } from "@/evaluator/sparql-evaluator.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import type { SelectQuery } from "@/parser/sparql-parser.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * EXISTS runs once for every outer solution, so a nested group that reads all
 * the data makes a query quadratic. These tests count work, not time: twice the
 * data must cost about twice the work, not four times.
 */

/** WorkedLimits adds up the work that counts. */
class WorkedLimits extends ExecutionLimits {
  public units = 0;

  public override countWork(units: number): void {
    this.units += units;
    super.countWork(units);
  }
}

const { literal, namedNode, quad } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);

/**
 * people is a store where everyone has an age, a spouse and two friends, and
 * every seventh person is a VIP.
 */
function people(count: number): MemoryStore {
  const store = new MemoryStore();
  for (let index = 0; index < count; index++) {
    const person = iri(`p${index}`);
    store.addQuad(quad(person, iri("age"), literal(String(index % 90))));
    store.addQuad(quad(person, iri("spouse"), iri(`p${index ^ 1}`)));
    store.addQuad(quad(person, iri("friend"), iri(`p${index ^ 1}`)));
    store.addQuad(quad(person, iri("friend"), iri(`p${index ^ 2}`)));
    if (index % 7 === 0) {
      store.addQuad(quad(person, iri("vip"), literal("1")));
    }
  }
  return store;
}

/** workFor returns the work of an EXISTS that holds for `kept` people. */
async function workFor(
  body: string,
  count: number,
  kept = count,
): Promise<number> {
  const query = new SparqlParser().parse(
    `PREFIX : <http://e/> SELECT ?s { ?s :age ?a FILTER EXISTS { ${body} } }`,
  ) as SelectQuery;
  const limits = new WorkedLimits();
  const rows = await new SparqlEvaluator(
    people(count),
    {},
  ).evaluateSelectTermBindings(query, undefined, limits);
  assert.equal(rows.length, kept);
  return limits.units;
}

const BODIES = [
  "?s :spouse ?o { ?o :age ?b OPTIONAL { ?o :none ?c } }",
  "?s :spouse ?o { ?o :age ?b OPTIONAL { ?o :spouse ?c } }",
  "?s :spouse ?o { ?o :age ?b MINUS { ?o :none ?c } }",
  "?s :spouse ?o { ?o :age ?b MINUS { ?b :age ?o } }",
  "?s :spouse ?o { ?o :age ?b BIND(1 AS ?k) }",
  "?s :spouse ?o { BIND(1 AS ?k) ?o :age ?b }",
  "?s :spouse ?o { MINUS { ?z :none ?c } ?o :age ?b }",
  "?s :spouse ?o { ?s :age ?a OPTIONAL { ?s :none ?c } ?o :age ?b }",
  '?s :spouse ?o { ?o :age ?b FILTER(?b != "x") }',
  "?s :spouse ?o { { ?o :age ?b OPTIONAL { ?o :none ?c } } BIND(1 AS ?k) }",
  "?s :spouse ?o { ?o :age ?b } UNION { ?o :none ?b }",
  "?s :friend ?o, ?z { ?o :age ?b OPTIONAL { ?o :none ?c } ?z :age ?d }",
  "{ ?s :spouse ?o } UNION { ?s :none ?o }",
  "?s :spouse ?o OPTIONAL { ?o :age ?b }",
  '?s :spouse ?o MINUS { ?o :age ?b FILTER(?b = "x") }',
];

for (const body of BODIES) {
  test(`EXISTS work grows with the data, not its square: ${body}`, async () => {
    const [small, large] = [await workFor(body, 200), await workFor(body, 400)];
    assert.ok(large < 2.5 * small, `${small} units, then ${large}`);
  });
}

// These hold for nobody. A FILTER that already fails must stop the rest.
const GUARDS = [
  "FILTER(?a = 999) ?z :age ?w",
  "?s :spouse ?o FILTER(?o = :none) ?z :age ?w",
  "?s :spouse ?o { FILTER(?a = 999) ?z :age ?w BIND(1 AS ?k) }",
  "{ FILTER(?a = 999) ?z :age ?w } UNION { ?s :none ?z }",
  "{ SELECT ?a { FILTER(?a = 999) ?z :age ?w } }",
];

for (const body of GUARDS) {
  test(`EXISTS stops at a FILTER that fails: ${body}`, async () => {
    const small = await workFor(body, 200, 0);
    const large = await workFor(body, 400, 0);
    assert.ok(large < 2.5 * small, `${small} units, then ${large}`);
  });
}

test("EXISTS reads all matches when each sibling has one", async () => {
  const all = "?b :age ?c";
  const without = await workFor(all, 200);
  const nested = await workFor(`${all} MINUS { ?b :spouse ?b }`, 200);
  assert.ok(nested < 3 * without, `${without} units, then ${nested}`);
});

test("EXISTS reads `?b :p ?b` whole for a seventh as many seeds", async () => {
  const some = "?b :vip ?c";
  const without = await workFor(some, 700);
  const nested = await workFor(`${some} MINUS { ?b :spouse ?b }`, 700);
  assert.ok(nested < 5 * without, `${without} units, then ${nested}`);
});

test("EXISTS reads few matches instead of adding many seeds", async () => {
  const many = "?s :spouse ?o . ?b :friend ?c .";
  const without = await workFor(many, 200);
  const nested = await workFor(`${many} OPTIONAL { ?c :only ?d }`, 200);
  assert.ok(nested < 1.5 * without, `${without} units, then ${nested}`);
});

test("looking for a graph among those of FROM NAMED counts as work", async () => {
  const workWith = async (graphs: number, rows: number): Promise<number> => {
    const named = Array.from(
      { length: graphs },
      (_, index) => `FROM NAMED <http://e/g${index}>`,
    ).join(" ");
    const query = new SparqlParser().parse(
      `SELECT * ${named} { VALUES ?n { ${"1 ".repeat(rows)} }
        FILTER NOT EXISTS { GRAPH <http://e/none> {} } }`,
    ) as SelectQuery;
    const limits = new WorkedLimits();
    await new SparqlEvaluator(people(1), {}).evaluateSelectTermBindings(
      query,
      undefined,
      limits,
    );
    return limits.units;
  };
  const tenRows = async (graphs: number): Promise<number> =>
    (await workWith(graphs, 11)) - (await workWith(graphs, 1));
  assert.equal((await tenRows(101)) - (await tenRows(1)), 10 * 100);
});
