import assert from "node:assert/strict";
import { test } from "node:test";
import { loadManifest, type W3cTestCase } from "./manifest.ts";
import { parseResultFile } from "./result-file.ts";
import { runSparql12Case, type Verdict } from "./sparql12-case.ts";

/** runCase runs one case whose fixtures are the given texts. */
function runCase(
  overrides: Partial<W3cTestCase>,
  files: Record<string, string>,
): Promise<Verdict> {
  const testCase: W3cTestCase = {
    id: "test:case",
    category: "test",
    kind: "query",
    name: "case",
    negativeSyntax: false,
    syntaxOnly: false,
    queryFile: "query.rq",
    dataFiles: [],
    graphData: [],
    resultFile: null,
    ...overrides,
  };
  return runSparql12Case(testCase, (file) => {
    const text = files[file.replace("test/", "")];
    if (text === undefined) throw new Error(`missing ${file}`);
    return text;
  });
}

const SELECT = "SELECT ?a { VALUES ?a { 1 } }";
const XSD_INTEGER = "http://www.w3.org/2001/XMLSchema#integer";

function srj(name: string, value: string): string {
  const term = { type: "literal", value, datatype: XSD_INTEGER };
  return JSON.stringify({
    head: { vars: [name] },
    results: { bindings: [{ [name]: term }] },
  });
}

function srx(name: string, value: string): string {
  return `<?xml version="1.0"?><!-- a comment -->
    <sparql xmlns="http://www.w3.org/2005/sparql-results#">
      <head><variable name="${name}"/></head>
      <results><result><binding name='${name}'>
        <literal datatype="${XSD_INTEGER}">${value}</literal>
      </binding></result></results></sparql>`;
}

test("SELECT results compare values and variable names", async () => {
  for (const [resultFile, write] of [
    ["r.srj", srj],
    ["r.srx", srx],
  ] as const) {
    const run = async (name: string, value: string) =>
      await runCase(
        { resultFile },
        { "query.rq": SELECT, [resultFile]: write(name, value) },
      );
    assert.deepEqual(await run("a", "1"), { status: "pass", how: "compared" });
    assert.equal((await run("a", "2")).status, "gap");
    assert.equal((await run("b", "1")).status, "gap");
  }
});

test("a variable that is never bound still has to match", async () => {
  const run = (vars: string[]) =>
    runCase(
      { resultFile: "r.srj" },
      {
        "query.rq": "SELECT ?a ?b {}",
        "r.srj": JSON.stringify({
          head: { vars },
          results: { bindings: [{}] },
        }),
      },
    );
  assert.equal((await run(["b", "a"])).status, "pass");
  assert.equal((await run(["a"])).status, "gap");
});

test("ASK results are compared", async () => {
  for (const [file, text] of [
    ["r.srj", '{"head":{},"boolean":true}'],
    ["r.srx", "<sparql><head/><boolean>true</boolean></sparql>"],
  ]) {
    const run = (query: string) =>
      runCase({ resultFile: file }, { "query.rq": query, [file]: text });
    assert.equal((await run("ASK {}")).status, "pass");
    assert.equal((await run("ASK { FILTER(false) }")).status, "gap");
    assert.equal((await run(SELECT)).status, "gap");
  }
});

test("update results compare the graph of each quad", async () => {
  const run = (graph: string) =>
    runCase(
      { kind: "update", resultFile: "r.trig" },
      {
        "query.rq": "INSERT DATA { GRAPH <http://e/g> { <a:s> <a:p> <a:o> } }",
        "r.trig": `<${graph}> { <a:s> <a:p> <a:o> }`,
      },
    );
  assert.equal((await run("http://e/g")).status, "pass");
  assert.equal((await run("http://e/other")).status, "gap");
});

test("a fixture that can't be read is an error, never a pass", async () => {
  const query = { "query.rq": SELECT };
  const good = { ...query, "r.srj": srj("a", "1") };
  const errors: [Partial<W3cTestCase>, Record<string, string>][] = [
    // An evaluation test without a result file.
    [{}, query],
    [{ resultFile: "r.srj" }, query],
    [{ resultFile: "r.srj" }, { ...query, "r.srj": "{" }],
    [{ resultFile: "r.srj" }, { ...query, "r.srj": "{}" }],
    [{ resultFile: "r.csv" }, { ...query, "r.csv": "a\n1" }],
    [{ resultFile: "r.srj", dataFiles: ["d.ttl"] }, good],
    [
      { resultFile: "r.srj", dataFiles: ["d.ttl"] },
      { ...good, "d.ttl": "<" },
    ],
    // A negative syntax test must not pass because its query is missing.
    [{ syntaxOnly: true, negativeSyntax: true }, {}],
  ];
  for (const [overrides, files] of errors) {
    const verdict = await runCase(overrides, files);
    assert.equal(verdict.status, "error", JSON.stringify([overrides, files]));
  }
});

test("syntax tests are only parsed, and say so", async () => {
  const run = (query: string, negativeSyntax: boolean) =>
    runCase({ syntaxOnly: true, negativeSyntax }, { "query.rq": query });
  assert.deepEqual(await run(SELECT, false), { status: "pass", how: "parsed" });
  assert.deepEqual(await run("SELECT", true), {
    status: "pass",
    how: "rejected",
  });
  assert.equal((await run("SELECT", false)).status, "gap");
  assert.equal((await run(SELECT, true)).status, "gap");
});

test("broken XML results throw instead of reading as empty", () => {
  const valid = srx("a", "1");
  assert.equal(parseResultFile("r.srx", valid, "").kind, "select");
  const broken = [
    "",
    valid.slice(0, -5),
    valid.replace("</binding>", ""),
    valid.replace(/<results>[^]*<\/results>/, ""),
    valid.replace("name='a'", "name='a"),
    valid.replace("name='a'", ""),
    valid.replace(">1<", ">&nope;<"),
    valid.replace(/literal/g, "unknown"),
    `${valid}<extra/>`,
    valid.replace(
      "</result>",
      `${/<binding[^]*<\/binding>/.exec(valid)?.[0]}</result>`,
    ),
    valid.replace("<results>", "<boolean>true</boolean><results>"),
    "<other><head/><boolean>true</boolean></other>",
    "<sparql><boolean>true</boolean></sparql>",
    "<sparql><head/><boolean>yes</boolean></sparql>",
  ];
  for (const text of broken) {
    assert.throws(() => parseResultFile("r.srx", text, ""), Error, text);
  }
});

test("the manifest loader reads update syntax tests", () => {
  const { cases, skipped } = loadManifest(
    "test",
    `@prefix mf: <http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#> .
    <#m> a mf:Manifest ; mf:entries ( <#bad> <#good> <#other> ) .
    <#bad> a mf:NegativeUpdateSyntaxTest ; mf:action <bad.ru> .
    <#good> a mf:PositiveUpdateSyntaxTest ; mf:action <good.ru> .
    <#other> a mf:UnknownTest ; mf:action <other.ru> .`,
  );
  assert.deepEqual(
    cases.map((item) => [item.queryFile, item.syntaxOnly, item.negativeSyntax]),
    [
      ["bad.ru", true, true],
      ["good.ru", true, false],
    ],
  );
  assert.equal(skipped, 1);
});

test("the order of rows is compared when the query sets one", async () => {
  const run = (direction: string) =>
    runCase(
      { resultFile: "r.srj" },
      {
        "query.rq": `SELECT ?a { VALUES ?a { 2 1 } } ORDER BY ${direction}(?a)`,
        "r.srj": JSON.stringify({
          head: { vars: ["a"] },
          results: {
            bindings: ["1", "2"].map((value) => ({
              a: { type: "literal", value, datatype: XSD_INTEGER },
            })),
          },
        }),
      },
    );
  assert.equal((await run("ASC")).status, "pass");
  assert.equal((await run("DESC")).status, "gap");
});

test("XML results decode entities and nested triple terms", () => {
  const term = (role: string, value: string) =>
    `<${role}><uri>http://e/${value}</uri></${role}>`;
  const text = `<sparql><head><variable name="a"/><variable name="b"/></head>
    <results><result>
      <binding name="a"><literal xml:lang="en">&amp;lt; &#65;&#x42;</literal></binding>
      <binding name="b"><triple>${term("subject", "s")}${term("predicate", "p")}
        ${term("object", "o")}</triple></binding>
    </result></results></sparql>`;
  const iri = (value: string) => ({
    termType: "NamedNode",
    value: `http://e/${value}`,
  });
  assert.deepEqual(parseResultFile("r.srx", text, ""), {
    kind: "select",
    variables: ["a", "b"],
    rows: [
      {
        a: { termType: "Literal", value: "&lt; AB", language: "en" },
        b: {
          termType: "Quad",
          value: "",
          subject: iri("s"),
          predicate: iri("p"),
          object: iri("o"),
        },
      },
    ],
  });
});
