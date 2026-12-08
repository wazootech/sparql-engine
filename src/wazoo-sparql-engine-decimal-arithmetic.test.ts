import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindValue,
  emptyEngine,
  XSD,
} from "@/wazoo-sparql-engine-test-helpers.ts";

/** bound evaluates one expression in BIND and returns "value^^type". */
async function bound(expression: string): Promise<string> {
  const value = await bindValue(
    emptyEngine(),
    `SELECT ?x WHERE { BIND(${expression} AS ?x) }`,
    "x",
  );
  if (value === null) {
    return "UNBOUND";
  }
  const datatype = (value.datatype ?? `${XSD}string`).slice(XSD.length);
  return `${value.value}^^${datatype}`;
}

// The queries from wazootech/sparql-engine#344.
test("xsd:decimal addition is exact", async () => {
  assert.equal(await bound("0.1 + 0.2"), "0.3^^decimal");
  assert.equal(await bound("1 - 0.9"), "0.1^^decimal");
});

test("xsd:decimal comparison is exact", async () => {
  assert.equal(await bound("(0.1 + 0.2) = 0.3"), "true^^boolean");
  assert.equal(await bound("(0.1 + 0.2) != 0.3"), "false^^boolean");
  assert.equal(await bound("(0.1 + 0.2) > 0.3"), "false^^boolean");
  assert.equal(await bound("0.30000000000000000001 > 0.3"), "true^^boolean");
});

test("xsd:decimal division keeps 18 fractional digits, truncated", async () => {
  assert.equal(await bound("STR(1 / -3)"), "-0.333333333333333333^^string");
  assert.equal(await bound("2 / 3"), "0.666666666666666666^^decimal");
  assert.equal(await bound("10 / 4"), "2.5^^decimal");
  assert.equal(await bound("0.000000000000000001 / 3"), "0^^decimal");
  assert.equal(await bound("1 / 0.0"), "UNBOUND");
});

test("xsd:decimal multiplication and large values stay exact", async () => {
  assert.equal(await bound("1.1 * 1.1"), "1.21^^decimal");
  assert.equal(
    await bound("123456789012345678901234567890.1 + 1"),
    "123456789012345678901234567891.1^^decimal",
  );
  assert.equal(
    await bound("-(0.30000000000000000001)"),
    "-0.30000000000000000001^^decimal",
  );
});

test("float and double operands still promote to floating point", async () => {
  assert.equal(await bound("0.1 + 0.2e0"), "0.30000000000000004^^double");
  assert.equal(await bound("1e0 / 3"), "0.3333333333333333^^double");
  assert.equal(await bound(`0.5 + "0.25"^^<${XSD}float>`), "0.75^^float");
  assert.equal(await bound("2 * 3"), "6^^integer");
});

test("ABS, CEIL, FLOOR and ROUND stay exact on xsd:decimal", async () => {
  assert.equal(
    await bound("ABS(-0.123456789012345678901)"),
    "0.123456789012345678901^^decimal",
  );
  assert.equal(await bound("ABS(0.1 / -5.1)"), "0.019607843137254901^^decimal");
  assert.equal(await bound("CEIL(2.000000000000000000001)"), "3^^decimal");
  assert.equal(await bound("FLOOR(-0.30000000000000000001)"), "-1^^decimal");
  assert.equal(await bound("ROUND(2.4999999999999999999)"), "2^^decimal");
  assert.equal(await bound("ROUND(2.5)"), "3^^decimal");
  assert.equal(await bound("ROUND(-2.5)"), "-2^^decimal");
  assert.equal(await bound("CEIL(-2.5)"), "-2^^decimal");
});
