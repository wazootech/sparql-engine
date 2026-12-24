import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { canonicalizeRdfTerm, DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { canonicalizeWazooSelectValue } from "../parity/parity-canonical.ts";
import {
  bindingRecord,
  type CanonicalTerm,
  isomorphicMultiset,
  selectRecord,
} from "./compare.ts";
import { parseDataFile } from "./data-file.ts";
import { loadManifest, type W3cTestCase } from "./manifest.ts";
import { parseResultSet } from "./result-set.ts";

// The differential runner compares with Comunica, in any row order. These
// compare the bindings tests with the W3C results, in order for ORDER BY.

const BASE = "http://www.w3.org/2009/sparql/docs/tests/data-sparql11/bindings/";
const read = (file: string): string =>
  readFileSync(
    new URL(`./fixtures/sparql11/bindings/${file}`, import.meta.url),
    "utf8",
  );

function loadStore(testCase: W3cTestCase): MemoryStore {
  const store = new MemoryStore();
  for (const file of testCase.dataFiles) {
    for (const quad of parseDataFile(file, read(file), BASE + file)) {
      store.addQuad(quad);
    }
  }
  for (const { file, graph } of testCase.graphData) {
    const name = DataFactory.namedNode(graph ?? BASE + file);
    for (const quad of parseDataFile(file, read(file), BASE + file)) {
      store.addQuad(quad.subject, quad.predicate, quad.object, name);
    }
  }
  return store;
}

const { cases } = loadManifest("bindings", read("manifest.ttl"));

test("the bindings manifest lists every vendored test", () => {
  assert.equal(cases.length, 30);
});

for (const testCase of cases) {
  test(`W3C ${testCase.id} gives the W3C result`, async () => {
    const file = testCase.resultFile!;
    const query = read(testCase.queryFile);
    const result = await new WazooSparqlEngine({
      store: loadStore(testCase),
    }).execute({ query: `BASE <${BASE}${testCase.queryFile}>\n${query}` });
    if (result.kind === "ask") {
      const expected = /<boolean>(true|false)<\/boolean>/.exec(read(file));
      assert.equal(String(result.data.boolean), expected?.[1]);
      return;
    }
    if (result.kind === "construct") {
      const records = (quads: ReturnType<typeof parseDataFile>) =>
        quads.map((quad) =>
          [quad.subject, quad.predicate, quad.object].map(canonicalizeRdfTerm),
        );
      const expected = parseDataFile(file, read(file), BASE + file);
      assert.ok(
        isomorphicMultiset(records(result.data.quads), records(expected)),
      );
      return;
    }
    assert.equal(result.kind, "select");
    if (result.kind !== "select") return;
    const actual = result.data.results.bindings.map((binding) => {
      const record: Record<string, CanonicalTerm> = {};
      for (const name of Object.keys(binding)) {
        record[name] = canonicalizeWazooSelectValue(binding[name]);
      }
      return record;
    });
    const expected = parseResultSet(file, read(file), BASE + file);
    assert.ok(
      isomorphicMultiset(actual.map(selectRecord), expected.map(selectRecord)),
    );
    if (/^ORDER BY/m.test(query)) {
      assert.deepEqual(actual.map(bindingRecord), expected.map(bindingRecord));
    }
  });
}
