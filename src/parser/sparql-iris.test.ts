import assert from "node:assert/strict";
import { test } from "node:test";
import { thrown } from "../../test/thrown.ts";
import { Parser } from "./mod.ts";
import { parseTurtleQuads } from "./turtle-parser.ts";

const PREFIX = "PREFIX : <http://e/> ";
const ESCAPABLE = "_~.-!$&'()*+,;=/?#@%";

/** projectedIri parses `prologue SELECT (iri AS ?r) {}` and returns the IRI. */
function projectedIri(
  prologue: string,
  iri: string,
  options: { baseIRI?: string; prefixes?: Record<string, string> } = {},
): string {
  const parser = new Parser({ sparqlStar: true, prefixes: options.prefixes });
  const query = `${prologue} SELECT (${iri} AS ?r) {}`;
  const ast = parser.parse(query, { baseIRI: options.baseIRI });
  const { variables } = ast as unknown as {
    variables: { expression: { value: string } }[];
  };
  return variables[0]!.expression.value;
}

/** parsedText returns the AST of a request as JSON, to look for IRIs in it. */
function parsedText(request: string): string {
  return JSON.stringify(new Parser({ sparqlStar: true }).parse(request));
}

test("parser: relative IRIs resolve as the Turtle parser resolves them", () => {
  const base = "http://b/x/y?q";
  for (const [reference, expected] of [
    ["../z", "http://b/z"],
    ["./z", "http://b/x/z"],
    ["//h/p", "http://h/p"],
    ["", "http://b/x/y?q"],
    ["?r", "http://b/x/y?r"],
    ["#f", "http://b/x/y?q#f"],
    ["é", "http://b/x/é"],
    ["http://E/a/../b", "http://E/a/../b"],
  ]) {
    const token = `<${reference}>`;
    assert.equal(projectedIri(`BASE <${base}>`, token), expected);
    assert.equal(projectedIri("", token, { baseIRI: base }), expected);
    const [quad] = parseTurtleQuads(`${token} <urn:p> 1 .`, base);
    assert.equal(quad!.subject.value, expected);
  }
});

test("parser: BASE and PREFIX declarations resolve in order", () => {
  const options = { baseIRI: "http://b/x/y/z" };
  assert.equal(projectedIri("BASE <../w/>", "<v>", options), "http://b/x/w/v");
  assert.equal(
    projectedIri("PREFIX p: <../n/> BASE <http://c/>", "p:a", options),
    "http://b/x/n/a",
  );
  assert.equal(
    projectedIri("BASE <http://c/d/> BASE <../e/> PREFIX p: <./f#>", "p:a"),
    "http://c/e/f#a",
  );
  assert.equal(projectedIri("PREFIX p: <//h/>", "p:", options), "http://h/");
});

test("parser: a relative IRI without a base is an error", () => {
  for (const request of [
    "SELECT (<../a> AS ?r) {}",
    "BASE <a/> SELECT * {}",
    "PREFIX p: <#> SELECT * {}",
    "INSERT DATA { <> <urn:p> 1 }",
  ]) {
    const error = thrown(() => new Parser().parse(request));
    assert.match(String(error), /because no base IRI was set/);
  }
});

test("parser: a prefixed name is joined, never resolved", () => {
  const base = "BASE <http://b/x/>";
  const dots = `${base} PREFIX p: <http://e/a/../b/>`;
  assert.equal(projectedIri(dots, "p:c"), "http://e/a/../b/c");
  assert.equal(projectedIri(dots, "p:d\\/..\\/c"), "http://e/a/../b/d/../c");
  const options = { prefixes: { p: "../n/" } };
  assert.equal(projectedIri(base, "p:c", options), "http://b/n/c");
  assert.equal(projectedIri(base, "p:", options), "http://b/n/");
});

test("parser: every PN_LOCAL_ESC character loses its backslash", () => {
  for (const character of ESCAPABLE) {
    const escaped = "\\" + character;
    const local = `${escaped}a${escaped}${escaped}b${escaped}`;
    const expected = `http://e/${local.replaceAll("\\", "")}`;
    assert.equal(projectedIri(PREFIX, `:${local}`), expected);
    const [quad] = parseTurtleQuads(`${PREFIX} :${local} <urn:p> 1 .`);
    assert.equal(quad!.subject.value, expected);
  }
});

test("parser: percent escapes stay as written", () => {
  assert.equal(projectedIri(PREFIX, ":a%7eb%2F"), "http://e/a%7eb%2F");
  assert.equal(projectedIri(PREFIX, ":a\\%7Eb"), "http://e/a%7Eb");
});

test("parser: escapes are removed wherever a prefixed name can appear", () => {
  for (const request of [
    "SELECT * { :a\\~b ?p ?o }",
    "SELECT * { ?s :a\\~b ?o }",
    "SELECT * { ?s ?p :a\\~b }",
    "SELECT * { ?s ^(:x/:a\\~b)* ?o }",
    "SELECT * { ?s !(:x|^:a\\~b) ?o }",
    'SELECT * { ?s ?p "x"^^:a\\~b }',
    "SELECT * { ?s ?p << :s :p :a\\~b >> }",
    "SELECT * { FILTER(:a\\~b(?x)) }",
    "SELECT * { FILTER(?x IN (:a\\~b)) }",
    "SELECT * { VALUES ?x { :a\\~b } }",
    "SELECT * FROM :a\\~b {}",
    "SELECT * FROM NAMED :a\\~b {}",
    "SELECT * { GRAPH :a\\~b { ?s ?p ?o } }",
    "SELECT * { SERVICE :a\\~b { ?s ?p ?o } }",
    "CONSTRUCT { ?s ?p :a\\~b } WHERE { ?s ?p ?o }",
    "DESCRIBE :a\\~b",
    "INSERT DATA { GRAPH :a\\~b { :s :p :o } }",
    "DELETE WHERE { :a\\~b ?p ?o }",
    "WITH :a\\~b DELETE { ?s ?p ?o } WHERE { ?s ?p ?o }",
    "INSERT { ?s ?p ?o } USING :a\\~b WHERE { ?s ?p ?o }",
    "CLEAR GRAPH :a\\~b",
    "LOAD :a\\~b",
    "COPY :a\\~b TO DEFAULT",
  ]) {
    const text = parsedText(PREFIX + request);
    assert.ok(text.includes('"http://e/a~b"'), request);
    assert.ok(!text.includes("\\"), request);
  }
});

test("parser: strings, variables and blank node labels keep their text", () => {
  const text = parsedText(
    PREFIX + 'SELECT ?a_b { _:a.b-c :p "a:b~\\\\~c", ":a\\\\~b" . ?a_b :q 1 }',
  );
  assert.ok(text.includes('"e_a.b-c"'));
  assert.ok(text.includes('"a:b~\\\\~c"'));
  assert.ok(text.includes('":a\\\\~b"'));
  assert.ok(text.includes('"a_b"'));
});
