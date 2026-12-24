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

/** people is a store where everyone has an age, a spouse and two friends. */
function people(count: number): MemoryStore {
  const store = new MemoryStore();
  for (let index = 0; index < count; index++) {
    const person = iri(`p${index}`);
    store.addQuad(quad(person, iri("age"), literal(String(index % 90))));
    store.addQuad(quad(person, iri("spouse"), iri(`p${index ^ 1}`)));
    store.addQuad(quad(person, iri("friend"), iri(`p${index ^ 1}`)));
    store.addQuad(quad(person, iri("friend"), iri(`p${index ^ 2}`)));
  }
  return store;
}

/** workFor returns the work of an EXISTS that holds for every person. */
async function workFor(body: string, count: number): Promise<number> {
  const query = new SparqlParser().parse(
    `PREFIX : <http://e/> SELECT ?s { ?s :age ?a FILTER EXISTS { ${body} } }`,
  ) as SelectQuery;
  const limits = new WorkedLimits();
  const rows = await new SparqlEvaluator(
    people(count),
    {},
  ).evaluateSelectTermBindings(query, undefined, limits);
  assert.equal(rows.length, count);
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
