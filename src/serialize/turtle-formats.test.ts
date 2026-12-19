import assert from "node:assert/strict";
import { test } from "node:test";
import { Parser } from "n3";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import {
  serializeTurtle,
  type TurtleFormat,
} from "@/serialize/turtle-writer.ts";
import { quadSetsIsomorphicAsSets } from "../../test/w3c/rdf-harness.ts";

const prefixes = { ex: "https://example.org/" };
const header = "@prefix ex: <https://example.org/> . ";
const graph = 'ex:s ex:p ex:a, ex:b ; ex:name "Name" .';

for (const format of ["trig", "n3"] as const) {
  test(`${format} groups triples and round-trips through an independent parser`, () => {
    const input =
      header + graph + (format === "trig" ? " ex:g { ex:s ex:p ex:c . }" : "");
    const quads = parseTurtleQuads(input);
    const output = serializeTurtle(quads, { format, prefixes });
    assert.ok(output.includes(header.trim()));
    assert.match(output, /ex:s ex:p ex:a, ex:b ;\s+ex:name "Name"/);
    const parsed = new Parser({ format }).parse(output);
    assert.ok(quadSetsIsomorphicAsSets(parsed, quads));
  });
}

test("unsupported formats throw before the empty input shortcut", () => {
  for (const format of ["xml", "json-ld", "", null]) {
    for (const quads of [[], parseTurtleQuads(header + graph)]) {
      assert.throws(
        () => serializeTurtle(quads, { format: format as TurtleFormat }),
        /Unsupported RDF format/,
      );
    }
  }
});

test("N3 rejects named graphs and RDF 1.2 syntax", () => {
  for (const input of [
    "ex:g { ex:s ex:p ex:a . }",
    'ex:s ex:p "name"@en--ltr .',
    "ex:s ex:p <<( ex:a ex:p ex:b )>> .",
  ]) {
    const quads = parseTurtleQuads(header + input);
    assert.throws(
      () => serializeTurtle(quads, { format: "n3" }),
      /N3 cannot serialize/,
    );
  }
});
