import { filterIsReady } from "@/evaluator/exists-filters.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import type { Expression, SelectQuery } from "@/parser/sparql-parser.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const one = DataFactory.literal("1");

function parsed(expression: string): Expression {
  const query = new SparqlParser().parse(
    `PREFIX : <http://e/> SELECT * { FILTER(${expression}) }`,
  ) as SelectQuery;
  const filter = query.where?.[0];
  assert.ok(filter?.type === "filter");
  return filter.expression;
}

const CASES: [expression: string, ready: boolean][] = [
  ["true", true],
  ["?a = 1", true],
  ["?a IN (1, 2) && BOUND(?a)", true],
  [":f(?a)", true],
  ["?a = ?b", false],
  ["?a IN (1, ?c)", false],
  ["!BOUND(?c)", false],
  ["COALESCE(?c, ?a) = 1", false],
  ["IF(true, ?a, ?c) = 1", false],
  ["isTRIPLE(<<( ?a ?a ?c )>>)", false],
  ["EXISTS { ?a ?a ?a }", false],
  ["?a = 1 && NOT EXISTS { ?a ?a ?a }", false],
  ["RAND() < 0.5", false],
  ["?a = 1 && rand() < 0.5", false],
  ["isBLANK(BNODE())", false],
  ["STRLEN(STRUUID()) > 1", false],
  ["isIRI(UUID())", false],
];

for (const [expression, ready] of CASES) {
  test(`filterIsReady is ${ready} for ${expression}`, () => {
    // ?a is bound in both rows, ?b in one and ?c in none.
    const rows: TermBinding[] = [{ a: one, b: one }, { a: one }];
    assert.equal(filterIsReady(parsed(expression), rows, undefined), ready);
  });
}
