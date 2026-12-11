import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindValue,
  emptyEngine,
  XSD,
} from "@/wazoo-sparql-engine-test-helpers.ts";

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
