import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindValue,
  emptyEngine,
  XSD,
} from "@/wazoo-sparql-engine-test-helpers.ts";

const evenMidpoint = "1.000000059604644775390625";
const aboveEvenMidpoint = evenMidpoint + "000000000001";
const belowOddMidpoint = "1.000000178813934326171874999999999999";
const integerMidpoint = 2n ** 54n + 2n ** 30n;
const overflowMidpoint = (2n ** 25n - 1n) * 2n ** 103n;
const subnormalMidpoint = "0." + (5n ** 150n).toString().padStart(150, "0");

for (const [expression, expected, datatype] of [
  ['"0.1"^^xsd:float + "0.2"^^xsd:float', "0.3", "float"],
  ['"1.0"^^xsd:float / "0.9"^^xsd:float', "1.1111112", "float"],
  [
    '("0.1"^^xsd:float + "0.2"^^xsd:float) = "0.3"^^xsd:float',
    "true",
    "boolean",
  ],
  ['"16777216"^^xsd:float + "1"^^xsd:float', "16777216", "float"],
  ['16777217 - "16777216"^^xsd:float', "0", "float"],
  ['0.12 = "0.12"^^xsd:float', "true", "boolean"],
  ['"0.1"^^xsd:float + 0e0', "0.10000000149011612", "double"],
  ['"3.4e38"^^xsd:float * 2', "INF", "float"],
  ['"1.262177448353619e-29"^^xsd:float + 0', "1.2621775e-29", "float"],
  ['"1"^^xsd:float / ("-1.4e-45"^^xsd:float / 2)', "-INF", "float"],
  [`"${evenMidpoint}"^^xsd:float + 0`, "1", "float"],
  [`"${aboveEvenMidpoint}"^^xsd:float + 0`, "1.0000001", "float"],
  [`"-${aboveEvenMidpoint}"^^xsd:float + 0`, "-1.0000001", "float"],
  [`"${belowOddMidpoint}"^^xsd:float + 0`, "1.0000001", "float"],
  [`${aboveEvenMidpoint} + "0"^^xsd:float`, "1.0000001", "float"],
  [`${integerMidpoint + 1n} = "${2n ** 54n}"^^xsd:float`, "false", "boolean"],
  [`"${overflowMidpoint - 1n}"^^xsd:float + 0`, "3.4028235e+38", "float"],
  [`"${overflowMidpoint}"^^xsd:float + 0`, "INF", "float"],
  [`"${subnormalMidpoint}"^^xsd:float + 0`, "0", "float"],
  [`"${subnormalMidpoint}1"^^xsd:float + 0`, "1e-45", "float"],
  [`xsd:float("${aboveEvenMidpoint}")`, "1.0000001", "float"],
  [`xsd:float("${aboveEvenMidpoint}"^^xsd:double)`, "1", "float"],
]) {
  test(expression, async () => {
    const value = await bindValue(
      emptyEngine(),
      `PREFIX xsd: <${XSD}> SELECT ?x WHERE { BIND(${expression} AS ?x) }`,
      "x",
    );
    assert.ok(value);
    assert.equal(value.value, expected);
    assert.equal(value.datatype, XSD + datatype);
  });
}

test("a long mantissa can offset an exponent outside the decimal parser's default bound", async () => {
  const digits = evenMidpoint.replace(".", "").padEnd(501, "0");
  const query = `PREFIX xsd: <${XSD}> SELECT ?x WHERE { BIND("${digits}1e-501"^^xsd:float + 0 AS ?x) }`;
  const value = await bindValue(emptyEngine(), query, "x");
  assert.equal(value?.value, "1.0000001");
});
