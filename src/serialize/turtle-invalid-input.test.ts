import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { serializeTurtle } from "@/serialize/turtle-writer.ts";
import { DataFactory } from "@/term/public.ts";

const { blankNode, literal, namedNode, quad } = DataFactory;
const ex = (name: string) => namedNode(`https://example.org/${name}`);
const fact = quad(ex("s"), ex("p"), ex("o"));

/** rejects asserts that the writer throws a RangeError that names `named`. */
function rejects(
  quads: ReturnType<typeof quad>[],
  named: string | RegExp,
  prefixes?: Record<string, string>,
) {
  assert.throws(
    () => serializeTurtle(quads, { prefixes }),
    (error: unknown) =>
      error instanceof RangeError &&
      (typeof named === "string"
        ? error.message.includes(named)
        : named.test(error.message)),
  );
}

test("serializeTurtle rejects a prefix name that marks blank nodes", () => {
  rejects([fact], '"_"', { _: "https://example.org/" });
});

test("serializeTurtle rejects a prefix name that starts with a digit", () => {
  rejects([fact], '"1x"', { "1x": "https://example.org/" });
});

test("serializeTurtle rejects an IRI that contains a space", () => {
  rejects([quad(ex("a b"), ex("p"), ex("o"))], "<https://example.org/a b>");
});

test("serializeTurtle rejects a blank node with an empty label", () => {
  rejects([quad(blankNode(""), ex("p"), ex("o"))], "blank node");
});

test("serializeTurtle rejects a literal that contains a lone surrogate", () => {
  rejects([quad(ex("s"), ex("p"), literal("a\uD800b"))], "literal");
});

test("serializeTurtle accepts the prefix names that the grammar allows", () => {
  for (const prefix of ["", "a", "a.b", "a-b", "a_b", "é", "a1"]) {
    const prefixes = { [prefix]: "https://example.org/" };
    const text = serializeTurtle([fact], { prefixes });
    assert.strictEqual(text.startsWith(`@prefix ${prefix}: `), true);
    assert.strictEqual(parseTurtleQuads(text).length, 1);
  }
});
