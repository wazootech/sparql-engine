import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTurtleQuads, QuadLimitError } from "@/mod.ts";

const S = "<urn:s> <urn:p>";

/** The number of quads in each document, without a limit. */
const DOCUMENTS: [string, string, number][] = [
  ["statements", `${S} 1 . ${S} 2 . ${S} 3 .`, 3],
  ["an object list", `${S} 1, 2, 3, 4 .`, 4],
  ["a list", `${S} (1 2 3) .`, 7],
  ["an empty list", `${S} () .`, 1],
  ["nested lists", `${S} (1 (2 ()) (3)) .`, 13],
  ["a list as subject", `(1 2) <urn:p> 3 .`, 5],
  ["blank nodes", `${S} [ <urn:q> [ <urn:q> [] ] ] .`, 3],
  ["a blank node as subject", `[ <urn:q> 1 ] .`, 1],
  ["reified triples", `<< ${S} << ${S} 1 >> >> <urn:q> 2 .`, 3],
  ["annotations", `${S} 1 {| <urn:q> 2 ; <urn:q> 3 |} .`, 4],
  ["graphs", `<urn:g> { ${S} 1 . ${S} (2) }`, 4],
];

for (const [name, text, count] of DOCUMENTS) {
  test(`maxQuads allows ${name} up to the limit and no further`, () => {
    assert.equal(parseTurtleQuads(text).length, count);
    assert.equal(parseTurtleQuads(text, "", { maxQuads: count }).length, count);
    assert.throws(
      () => parseTurtleQuads(text, "", { maxQuads: count - 1 }),
      QuadLimitError,
    );
  });
}

test("a limit ends with its parse", () => {
  const text = `${S} 1, 2, 3 .`;
  assert.throws(() => parseTurtleQuads(text, "", { maxQuads: 1 }));
  assert.equal(parseTurtleQuads(text).length, 3);
});

for (const [name, text] of [
  ["an object list", `${S} ${"1,".repeat(5_000)}`],
  ["a list", `${S} (${"1 ".repeat(5_000)}`],
  ["open lists", `${S} ${"(".repeat(5_000)}`],
  ["open blank nodes", `${S} ${"[<urn:p> ".repeat(5_000)}`],
  ["open reified triples", "<<".repeat(5_000)],
]) {
  test(`maxQuads stops ${name} before the end of the document`, () => {
    // The text after the limit is not valid, so only a full parse sees it.
    assert.throws(
      () => parseTurtleQuads(`${text} §`, "", { maxQuads: 100 }),
      QuadLimitError,
    );
  });
}

test("maxQuads allows triple terms in each other, up to a depth", () => {
  const nested = (depth: number) =>
    `${S} ${`<<( ${S} `.repeat(depth)}1 ${")>>".repeat(depth)} .`;
  const options = { maxQuads: 1 };
  assert.equal(parseTurtleQuads(nested(1_000), "", options).length, 1);
  assert.equal(parseTurtleQuads(nested(1_001)).length, 1);
  assert.throws(
    () => parseTurtleQuads(nested(1_001), "", options),
    /levels deep/,
  );
  const many = Array(1_500).fill(`${S} <<( ${S} 1 )>> .`).join("\n");
  assert.equal(parseTurtleQuads(many, "", { maxQuads: 1_500 }).length, 1_500);
});

test("maxQuads limits the text that a long base or prefix adds", () => {
  const long = `http://x/${"a".repeat(100_000)}`;
  const start = `@base <${long}/> . @prefix p: <${long}#> .\n`;
  const names = (count: number) => start + "<s> p:p p:o .\n".repeat(count);
  const options = { maxQuads: 10_000 };
  assert.equal(parseTurtleQuads(names(40), "", options).length, 40);
  assert.throws(() => parseTurtleQuads(names(100), "", options), /in full/);
  assert.equal(parseTurtleQuads(names(100)).length, 100);
});

test("a base with many segments doesn't slow down a parse", () => {
  const base = `http://x/${"a/".repeat(10_000)}`;
  const started = performance.now();
  const quads = parseTurtleQuads("<b/../c> <urn:p> 1 .\n".repeat(200), base);
  assert.ok(performance.now() - started < 2_000);
  assert.equal(quads[0].subject.value, `${base}c`);
});

test("maxQuads stops work that a short document can ask for", () => {
  const options = { maxQuads: 10_000 };
  const started = performance.now();
  for (const part of ["true", "false", "true1", "false-2.5e3", "true.5"]) {
    const list = `${S} (${part.repeat(40_000)}) .`;
    assert.throws(() => parseTurtleQuads(list, "", options), /without a space/);
  }
  const base = `http://x/${"a/".repeat(50_000)}${"../".repeat(50_000)}`;
  const names = "<s> <urn:p> 1 .\n".repeat(1_000);
  assert.throws(() => parseTurtleQuads(names, base, options), /in full/);
  assert.ok(performance.now() - started < 2_000);
  const few = `${S} (true false${"true".repeat(20)}) .`;
  assert.equal(parseTurtleQuads(few, "", options).length, 45);
});
