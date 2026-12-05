import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { ExpressionEvaluator } from "@/evaluator/expression-evaluator.ts";
import { TERM_BYTES } from "@/evaluator/term-size.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Expression, SelectQuery } from "@/parser/sparql-parser.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/** CountedLimits adds up the bytes that count. */
class CountedLimits extends ExecutionLimits {
  public counted = 0;

  public override countBytes(count: number): void {
    this.counted += count;
    super.countBytes(count);
  }
}

const XSD = "http://www.w3.org/2001/XMLSchema#";
const DIGITS = "9".repeat(200);
const YEAR = "9".repeat(50);

const { literal, namedNode } = DataFactory;

/** FUNCTIONS are custom functions that build a text. */
const FUNCTIONS = {
  "urn:text": () => literal("ab".repeat(100)),
  "urn:language": () => literal("ab".repeat(100), "en"),
  "urn:iri": () => namedNode(`urn:${"ab".repeat(100)}`),
};

/** NEW are expressions whose value has a text that was not there before. */
const NEW = [
  `-(${DIGITS})`,
  `${DIGITS} + 1`,
  `${DIGITS} * ${DIGITS}`,
  "1 / 3",
  `ABS(-(${DIGITS}))`,
  `CEIL(${DIGITS})`,
  `+"${DIGITS}"^^<${XSD}long>`,
  `<${XSD}integer>("${DIGITS}")`,
  `<${XSD}integer>(1e200)`,
  `<${XSD}decimal>(${DIGITS})`,
  `<${XSD}double>("0.12345678901234567")`,
  `<${XSD}string>(+"${DIGITS}"^^<${XSD}long>)`,
  `<${XSD}dateTime>("${YEAR}-01-01"^^<${XSD}date>)`,
  `<${XSD}date>("${YEAR}-01-01T00:00:00Z"^^<${XSD}dateTime>)`,
  'UCASE("\u0390\u0390\u0390\u0390\u0390\u0390")',
  'LCASE("\u0130\u0130\u0130\u0130\u0130\u0130\u0130\u0130")',
  'UCASE("abcdefghijklmnop"@en--rtl)',
  'CONCAT("abcdefgh", "ijklmnop")',
  'MD5("a")',
  'SHA1("a")',
  'SHA256("a")',
  'SHA384("a")',
  'SHA512("a")',
  "NOW()",
  "RAND()",
  "UUID()",
  "STRUUID()",
  "<urn:text>()",
  "<urn:language>()",
  "<urn:iri>()",
  'IF(true, SHA256("a"), 1)',
  'COALESCE(?unbound, SHA256("a"))',
  'STRDT(SHA256("a"), <urn:type>)',
];

/** SHARED are expressions whose value has a text of their operand. */
const SHARED = [
  `STR("${DIGITS}")`,
  `<${XSD}string>("${DIGITS}")`,
  `IF(true, "${DIGITS}", 1)`,
  `COALESCE(?unbound, "${DIGITS}")`,
  `STRLANG("${DIGITS}", "en")`,
  `STRDT("${DIGITS}", <urn:type>)`,
  `IRI("urn:${DIGITS}")`,
];

/** evaluated returns the value of an expression and the bytes it counted. */
function evaluated(text: string, maxRows?: number): [RdfTerm, number] {
  const query = new SparqlParser().parse(
    `SELECT (${text} AS ?value) {}`,
  ) as SelectQuery;
  const { expression } = query.variables[0] as { expression: Expression };
  const limits = new CountedLimits({ maxRows });
  const value = new ExpressionEvaluator({ functions: FUNCTIONS }).evaluate(
    expression,
    {},
    { limits },
  );
  assert.ok(value);
  return [value, limits.counted];
}

for (const text of NEW) {
  test(`countedResult - counts the value of ${text.slice(0, 40)}`, () => {
    const [value, bytes] = evaluated(text, 1000);
    assert.ok(value.value.length > 12);
    assert.ok(bytes >= TERM_BYTES + 2 * value.value.length, String(bytes));
    if (!/NOW|RAND|UUID/.test(text)) {
      assert.deepEqual(value, evaluated(text)[0]);
    }
  });
}

for (const text of SHARED) {
  test(`countedResult - counts no text for ${text.slice(0, 40)}`, () => {
    assert.ok(evaluated(text, 1000)[1] <= TERM_BYTES + 4);
  });
}
