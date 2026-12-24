import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import {
  bindValue,
  emptyEngine,
  XSD,
} from "@/wazoo-sparql-engine-test-helpers.ts";

const PREFIX = `PREFIX xsd: <${XSD}> PREFIX : <http://e/>`;

/** evaluate returns the value of one expression, or "error". */
async function evaluate(expression: string): Promise<unknown> {
  const query = `${PREFIX} SELECT ?v { BIND(${expression} AS ?v) }`;
  return (await bindValue(emptyEngine(), query, "v"))?.value ?? "error";
}

/** Each type has forms that are true, false and invalid, split by "|". */
const FORMS: Record<string, [string, string, string]> = {
  boolean: ["true|1", "false|0", "z||TRUE| true |1 "],
  integer: ["1|+1|-7|007", "0|-0|00", "|abc| |0x1|0x0|1.0|1e0| 1|1 |\\n1"],
  decimal: ["1|1.|.5|-1.5", "0|0.0|-.0", "| |.|0x0|1e0|Infinity|INF|NaN| 1.0 "],
  float: ["1|1e0|.5E-1|INF|-INF|+INF", "0|0e5|NaN", "| |x|Infinity|0x1|1e| 1 "],
  double: ["1|1.E+2|-INF", "0.0|-0|NaN", "| |x|Infinity|-NaN|inf|0b1|1 "],
  nonPositiveInteger: ["-1", "0", "|1|-0x1|-1 "],
  negativeInteger: ["-1", "", "0|1|-1.0| -1"],
  nonNegativeInteger: ["1", "0|-0", "|-1|0x1| 0"],
  positiveInteger: ["1", "", "0|-1|1e0| 1"],
  long: ["9223372036854775807", "0", "9223372036854775808|0x1"],
  int: ["-2147483648", "0", "2147483648|-2147483649| 0"],
  short: ["32767|-32768", "0", "32768|-32769|"],
  byte: ["127|-128", "0", "128|-129|300|0x0"],
  unsignedLong: ["18446744073709551615", "0", "18446744073709551616|-1"],
  unsignedInt: ["4294967295", "0", "4294967296|-1"],
  unsignedShort: ["65535", "0", "65536|-1|"],
  unsignedByte: ["255", "0", "256|-1| "],
};

test("the boolean value of each datatype follows its lexical form", async () => {
  const split = (forms: string) => forms.split("|");
  for (const [type, [truthy, falsy, invalid]] of Object.entries(FORMS)) {
    const literal = (form: string) => `"${form}"^^xsd:${type}`;
    for (const form of split(truthy)) {
      assert.equal(await evaluate(`!${literal(form)}`), "false", literal(form));
    }
    for (const form of falsy === "" ? [] : split(falsy)) {
      assert.equal(await evaluate(`!${literal(form)}`), "true", literal(form));
    }
    for (const form of split(invalid)) {
      assert.equal(await evaluate(`!${literal(form)}`), "error", literal(form));
    }
  }
});

test("an invalid form is an error in IF, && and ||", async () => {
  for (const literal of ['"z"^^xsd:boolean', '""^^xsd:integer']) {
    assert.equal(await evaluate(`IF(${literal}, 1, 2)`), "error");
    assert.equal(await evaluate(`${literal} || true`), "true");
    assert.equal(await evaluate(`${literal} || false`), "error");
    assert.equal(await evaluate(`${literal} && false`), "false");
    assert.equal(await evaluate(`${literal} && true`), "error");
  }
});

test("arithmetic and comparison read numbers as before", async () => {
  assert.equal(await evaluate('"0x1"^^xsd:integer + 1'), "2");
  assert.equal(await evaluate('" 1 "^^xsd:double = 1'), "true");
  assert.equal(await evaluate('"300"^^xsd:byte > 200'), "true");
});

test("DELETE keeps a triple whose filter has no boolean value", async () => {
  const store = new MemoryStore();
  const engine = new WazooSparqlEngine({ store });
  await engine.execute({
    query: `${PREFIX} INSERT DATA {
      :a :ok "n"^^xsd:boolean . :b :ok false . :c :ok true }`,
  });
  await engine.execute({
    query: `${PREFIX} DELETE { ?s :ok ?v } WHERE { ?s :ok ?v FILTER(!?v) }`,
  });
  const left = store.getQuads(null, null, null, null);
  assert.deepEqual(left.map((quad) => quad.subject.value).sort(), [
    "http://e/a",
    "http://e/c",
  ]);
});
