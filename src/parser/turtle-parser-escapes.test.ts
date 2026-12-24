import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { escapeLiteral } from "@/serialize/turtle-escape.ts";
import { thrown } from "../../test/thrown.ts";

// String.raw keeps every backslash as it would be in the document.
const { raw } = String;

/** readString returns the value of one string literal, quotes included. */
function readString(token: string): string {
  return parseTurtleQuads(`<urn:s> <urn:p> ${token} .`)[0].object.value;
}

test("turtle-parser: an escaped backslash is never the start of another escape", () => {
  const cases: [body: string, value: string][] = [
    [raw`\\u0041`, raw`\u0041`],
    [raw`\\U00000041`, raw`\U00000041`],
    [raw`\\n \\t \\\\`, raw`\n \t ` + "\\\\"],
    [raw`\\\u0041`, raw`\A`],
    [raw`\\\\u0041`, raw`\\u0041`],
    // JSON writes an emoji as two surrogates. They are only text here.
    [raw`\\uD83D\\uDE00`, raw`\uD83D\uDE00`],
  ];
  for (const [body, value] of cases) {
    for (const quote of ['"', "'", '"""', "'''"]) {
      assert.equal(readString(quote + body + quote), value, quote + body);
    }
  }
});

test("turtle-parser: the output of a unicode escape is never an escape", () => {
  // U+005C is the backslash itself.
  assert.equal(readString(raw`"\u005Cn"`), raw`\n`);
  assert.equal(readString(raw`"\u005C\u005C"`), "\\\\");
  assert.equal(readString(raw`"\U0000005Cu0041"`), raw`\u0041`);
});

test("turtle-parser: reads every escape a string may contain", () => {
  assert.equal(
    readString(raw`"\t\b\n\r\f\"\'\\ \u00e9 \U0001F600"`),
    "\t\b\n\r\f\"'\\ \u00e9 \u{1F600}",
  );
});

test("turtle-parser: a real surrogate escape is still an error", () => {
  assert.match(
    thrown(() => readString(raw`"\\\uD83D"`)).message,
    /surrogate code point/,
  );
});

test("turtle-parser: reads back the text the writer wrote", () => {
  const texts = [
    raw`"caf\u00e9"`,
    raw`C:\users\u0041bc\new`,
    raw`\\u0041\\\n`,
    'line\nbreak\t"quoted"\\',
  ];
  for (const text of texts) {
    assert.equal(readString(`"${escapeLiteral(text)}"`), text);
  }
});

test("turtle-parser: an IRI still decodes only unicode escapes", () => {
  const [quad] = parseTurtleQuads(raw`<urn:\u0041\U00000042> <urn:p> 1 .`);
  assert.equal(quad.subject.value, "urn:AB");
  assert.match(
    thrown(() => parseTurtleQuads(raw`<urn:a\u005Cu0041> <urn:p> 1 .`)).message,
    /disallowed character/,
  );
});

/** readIris returns the subject and graph IRIs of a one-quad document. */
function readIris(text: string): string[] {
  const [{ subject, graph }] = parseTurtleQuads(text, "http://base/");
  return [subject.value, graph.value];
}

test("turtle-parser: directives decode the escapes of their IRI", () => {
  for (const iri of [raw`<http://e/\u00e9/>`, raw`<http://e/\U000000E9/>`]) {
    for (const [directive, subject] of [
      [`@prefix p: ${iri} .`, "p:s"],
      [`PREFIX p: ${iri}`, "p:s"],
      [`@base ${iri} .`, "<s>"],
      [`BASE ${iri}`, "<s>"],
    ]) {
      const expected = "http://e/é/s";
      const turtle = `${directive} ${subject} <urn:p> 1 .`;
      assert.deepEqual(readIris(turtle), [expected, ""], turtle);
      const trig = `${directive} ${subject} { ${subject} <urn:p> 1 . }`;
      assert.deepEqual(readIris(trig), [expected, expected], trig);
    }
  }
});

test("turtle-parser: a directive refuses an escaped character an IRI can't hold", () => {
  for (const directive of ["@prefix p:", "PREFIX p:", "@base", "BASE"]) {
    const end = directive.startsWith("@") ? " ." : "";
    const text = directive + raw` <http://e/\u0020>` + end;
    assert.match(String(thrown(() => parseTurtleQuads(text))), /disallowed/);
  }
});
