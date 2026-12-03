import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";

test("turtle-parser: an unnamed node never takes a label the document writes", () => {
  const [city, home, other] = parseTurtleQuads(
    '<urn:ann> <urn:home> [ <urn:city> "Turin" ] . _:b1 <urn:city> "Rome" .',
  );
  assert.equal(city.subject.value, home.object.value);
  assert.equal(other.subject.value, "b1");
  assert.notEqual(home.object.value, "b1");
});

test("turtle-parser: collections and reifiers skip written labels too", () => {
  const quads = parseTurtleQuads(
    "_:b1 <urn:p> _:b2, _:b3 . <urn:a> <urn:list> ( 1 2 ) . << <urn:a> <urn:p> <urn:b> >> <urn:q> 1 .",
  );
  const made = quads
    .slice(2)
    .flatMap((quad) => [quad.subject, quad.object])
    .filter((term) => term.termType === "BlankNode")
    .map((term) => term.value);
  assert.deepEqual([...new Set(made)].sort(), ["b4", "b5", "b6"]);
});

test("turtle-parser: labels start at b1 when the document writes none", () => {
  for (let parse = 0; parse < 2; parse += 1) {
    const [quad] = parseTurtleQuads("<urn:a> <urn:p> [] .");
    assert.equal(quad.object.value, "b1");
  }
});
