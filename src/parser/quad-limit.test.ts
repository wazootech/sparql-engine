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
