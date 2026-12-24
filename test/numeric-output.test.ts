import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { MemoryStore } from "@/store/memory-store.ts";
import { formatNumber, XSD_DECIMAL, XSD_DOUBLE } from "@/term/mod.ts";
import { isNumericLexicalForm } from "@/term/numeric-lexical-form.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const XSD = "http://www.w3.org/2001/XMLSchema#";
const engine = new WazooSparqlEngine({ store: new MemoryStore() });

/** evaluate returns the text and datatype of each literal in the result. */
async function evaluate(select: string): Promise<[string, string][]> {
  const result = await engine.execute({
    query: `PREFIX xsd: <${XSD}> SELECT ${select}`,
  });
  assert.ok(result.kind === "select");
  return result.data.results.bindings.flatMap((binding) =>
    Object.values(binding).flatMap((value): [string, string][] =>
      value.type === "literal" ? [[value.value, value.datatype ?? ""]] : [],
    ),
  );
}

test("xsd:decimal writes plain decimal text with the exact value", async () => {
  const long = `${"9".repeat(500)}.${"1".repeat(500)}`;
  const cases = [
    ["1e-7", "0.0000001"],
    ["-1e-7", "-0.0000001"],
    ["1e21", "1000000000000000000000"],
    ["1.5e300", `15${"0".repeat(299)}`],
    ["5e-324", `0.${"0".repeat(323)}5`],
    ["-0e0", "0"],
    ['"1e-7"^^xsd:float', "0.00000010000000116860974"],
    ["0.0000001", "0.0000001"],
    ["0.12345678901234567890123", "0.12345678901234567890123"],
    ['" +007.500 "', "7.5"],
    ['"-0.0"', "0"],
    ['"-.5"', "-0.5"],
    ['"5."', "5"],
    ['"0.0000004"', "0.0000004"],
    [`"${long}"`, long],
    ["123456789012345678901234567890", "123456789012345678901234567890"],
    ["true", "1"],
  ];
  for (const [operand, expected] of cases) {
    const value = await evaluate(`(xsd:decimal(${operand}) AS ?v) {}`);
    assert.deepEqual(value, [[expected, XSD_DECIMAL]], operand);
  }
  assert.deepEqual(
    await evaluate('(xsd:decimal("INF"^^xsd:double) AS ?v) {}'),
    [],
  );
});

test("only float and double text has an exponent", () => {
  assert.equal(formatNumber(1e-7, XSD_DECIMAL), "0.0000001");
  assert.equal(formatNumber(1e21, `${XSD}integer`), `1${"0".repeat(21)}`);
  assert.equal(formatNumber(1e-7, XSD_DOUBLE), "1e-7");
});

const exponent = fc.integer({ min: -320, max: 308 });
const digits = fc.bigInt({ min: -(10n ** 25n), max: 10n ** 25n });
const operand = fc.oneof(
  fc.tuple(digits, exponent).map(([n, e]) => `"${n}e${e}"^^xsd:double`),
  fc
    .tuple(digits, fc.integer({ min: -45, max: 38 }))
    .map(([n, e]) => `"${n}e${e}"^^xsd:float`),
  fc
    .tuple(digits, fc.integer({ min: 0, max: 30 }))
    .map(([n, zeros]) => `"${n}.${"0".repeat(zeros)}7"^^xsd:decimal`),
  digits.map((n) => `"${n}"^^xsd:integer`),
  digits.map((n) => `"${n % 100n}"^^xsd:byte`),
);
const FUNCTIONS = [
  "xsd:decimal(?a)",
  "xsd:decimal(STR(?a))",
  "xsd:integer(?a)",
  "xsd:float(?a)",
  "xsd:double(?a)",
  "(?a + ?b)",
  "(?a - ?b)",
  "(?a * ?b)",
  "(?a / ?b)",
  "(-?a)",
  "ABS(?a)",
  "CEIL(?a)",
  "FLOOR(?a)",
  "ROUND(?a)",
  "STRLEN(STR(?a))",
  "xsd:decimal(?a / ?b)",
];
const AGGREGATES = ["SUM", "AVG", "MIN", "MAX", "COUNT", "SAMPLE"];

test("every number the engine produces has a valid lexical form", async () => {
  const functions = FUNCTIONS.map((text, index) => `(${text} AS ?f${index})`);
  const aggregates = AGGREGATES.map((name) => `(${name}(?a) AS ?${name})`);
  await fc.assert(
    fc.asyncProperty(operand, operand, operand, async (a, b, c) => {
      const produced = [
        ...(await evaluate(
          `${functions.join(" ")} { VALUES (?a ?b) { (${a} ${b}) } }`,
        )),
        ...(await evaluate(
          `${aggregates.join(" ")} { VALUES ?a { ${a} ${b} ${c} } }`,
        )),
      ];
      assert.ok(produced.length > AGGREGATES.length);
      for (const [text, datatype] of produced) {
        assert.ok(isNumericLexicalForm(text, datatype), `${text} ${datatype}`);
      }
    }),
    { numRuns: 200, seed: 416 },
  );
});

test("date parts have a valid lexical form", async () => {
  const names = ["YEAR", "MONTH", "DAY", "HOURS", "MINUTES", "SECONDS"];
  for (const seconds of ["00", "00.0000001", "59.123456789", "07.0"]) {
    const date = `"2020-01-02T03:04:${seconds}Z"^^xsd:dateTime`;
    const parts = await evaluate(
      `${names.map((name) => `(${name}(${date}) AS ?${name})`).join(" ")} {}`,
    );
    assert.equal(parts.length, names.length);
    for (const [text, datatype] of parts) {
      assert.ok(isNumericLexicalForm(text, datatype), `${text} ${datatype}`);
    }
  }
});

test("AVG of decimals does not produce an exponent or an infinity", async () => {
  const average = (values: string) =>
    evaluate(`(AVG(?a) AS ?v) { VALUES ?a { ${values} } }`);
  const [[small]] = await average("0.0000001 0.0000001 0.0000002");
  assert.ok(isNumericLexicalForm(small, XSD_DECIMAL), small);
  const huge = `${"1".repeat(400)}.0`;
  assert.deepEqual(await average(`${huge} 0.0 0.0`), [
    [`${"037".repeat(133)}0.3`.replace(/^0/, ""), XSD_DECIMAL],
  ]);
});
