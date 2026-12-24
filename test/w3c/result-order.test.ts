import assert from "node:assert/strict";
import { test } from "node:test";
import { Parser } from "@/parser/mod.ts";
import type { CanonicalTerm } from "./compare.ts";
import { compareResults } from "./sparql12-case.ts";
import type { ResultRow, W3cResult } from "./result-file.ts";

const XSD = "http://www.w3.org/2001/XMLSchema#";
const iri = (value: string): CanonicalTerm => ({
  termType: "NamedNode",
  value,
});
const text = (value: string): CanonicalTerm => ({ termType: "Literal", value });
const number = (value: string, type = "integer"): CanonicalTerm => ({
  termType: "Literal",
  value,
  datatype: XSD + type,
});
const english = (value: string): CanonicalTerm => ({
  ...text(value),
  language: "en",
});

/** accepts reports whether the actual rows may come from the ORDER BY. */
function accepts(orderBy: string, expected: ResultRow[], actual: ResultRow[]) {
  const query = new Parser().parse(`SELECT ?a ?b {} ${orderBy}`);
  assert.ok(query.type === "query" && query.queryType === "SELECT");
  const result = (rows: ResultRow[]): W3cResult => ({
    kind: "select",
    variables: ["a", "b"],
    rows,
  });
  return compareResults(result(actual), result(expected), query.order) === null;
}

test("rows in the wrong order fail, and only with an ORDER BY", () => {
  for (const [first, second] of [
    [number("1"), number("2")],
    [text("a"), text("b")],
    [iri("a"), iri("b")],
    [iri("z"), text("a")],
  ]) {
    const rows = [{ a: first }, { a: second }];
    const swapped = [{ a: second }, { a: first }];
    assert.equal(accepts("ORDER BY ?a", rows, rows), true);
    assert.equal(accepts("ORDER BY ?a", rows, swapped), false);
    assert.equal(accepts("ORDER BY DESC(?a)", swapped, rows), false);
    assert.equal(accepts("", rows, swapped), true);
  }
  assert.equal(
    accepts("ORDER BY ?a", [{}, { a: text("a") }], [{ a: text("a") }, {}]),
    false,
  );
});

test("ties may come in any order", () => {
  const rows = [
    { a: number("1"), b: text("x") },
    { a: number("1.0", "decimal"), b: text("y") },
    { a: number("2"), b: text("z") },
  ];
  const tied = [rows[1], rows[0], rows[2]];
  assert.equal(accepts("ORDER BY ?a", rows, tied), true);
  assert.equal(accepts("ORDER BY ?a ?b", rows, tied), false);
  assert.equal(
    accepts("ORDER BY ?a", rows, [rows[2], ...rows.slice(0, 2)]),
    false,
  );
});

test("an order that SPARQL leaves open is not checked", () => {
  // 5 and "a" have no fixed order, so 5 may come before, between or after.
  const rows = [{ a: number("5") }, { a: text("a") }, { a: text("b") }];
  assert.equal(accepts("ORDER BY ?a", rows, [rows[1], rows[2], rows[0]]), true);
  const tagged = [{ a: english("a") }, { a: english("b") }];
  assert.equal(accepts("ORDER BY ?a", tagged, [tagged[1], tagged[0]]), true);
  // The value of an expression is not in the result.
  const texts = [{ a: text("a") }, { a: text("b") }];
  assert.equal(
    accepts("ORDER BY STRLEN(?a)", texts, [texts[1], texts[0]]),
    true,
  );
});
