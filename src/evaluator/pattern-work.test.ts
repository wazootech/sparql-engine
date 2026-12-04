import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  extendedBinding,
  patternVariables,
} from "@/evaluator/extended-binding.ts";
import { sharedVars } from "@/evaluator/join-bindings.ts";
import { npsExclusions } from "@/evaluator/path-nps-items.ts";
import { triplesWork } from "@/evaluator/update-template.ts";
import type { RdfQuadObject } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, probeQuadIndex } from "@/quad-index.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rejected } from "../../test/thrown.ts";

/** WorkedLimits adds up the work that counts. */
class WorkedLimits extends ExecutionLimits {
  public units = 0;

  public override countWork(units: number): void {
    this.units += units;
    super.countWork(units);
  }
}

const { blankNode, namedNode, quad, variable } = DataFactory;
const [a, b, p] = ["a", "b", "p"].map((name) => namedNode(`urn:${name}`));
const [s, o] = [variable("s"), variable("o")];

test("extendedBinding - keeps only a quad that agrees", () => {
  const variables = patternVariables(s, p, o);
  const extended = extendedBinding({ s: a }, variables, quad(a, p, b));
  assert.deepEqual(extended, { s: a, o: b });
  assert.equal(extendedBinding({ s: b }, variables, quad(a, p, b)), null);
});

test("extendedBinding - a repeated variable has one term", () => {
  const same: [subject: typeof s, predicate: typeof s | typeof p][] = [
    [s, p],
    [o, s],
    [s, s],
  ];
  for (const [subject, predicate] of same) {
    const variables = patternVariables(subject, predicate, s);
    assert.notEqual(extendedBinding({}, variables, quad(p, p, p)), null);
    assert.equal(extendedBinding({}, variables, quad(a, p, b)), null);
  }
});

test("sharedVars - stops reading once every variable is shared", () => {
  const left = Array.from({ length: 100 }, () => ({ a, b }));
  const some = new WorkedLimits({ maxRows: 1 });
  assert.deepEqual(sharedVars(left, [{ a }], some), ["a"]);
  const all = new WorkedLimits({ maxRows: 1 });
  assert.deepEqual(sharedVars(left, [{ a, p }], all), ["a"]);
  assert.ok(some.units < 10);
  assert.ok(all.units > 100);
});

test("probeQuadIndex - a term without quads needs no other index", () => {
  const index = buildQuadIndex([quad(a, p, b)]);
  assert.deepEqual(probeQuadIndex(index, index.quads, b, p, b), []);
  assert.equal(index.byPredicate, null);
  assert.equal(index.byObject, null);
  assert.equal(probeQuadIndex(index, index.quads, a, p, b).length, 1);
});

test("npsExclusions - builds the sets of a path once", () => {
  const limits = new WorkedLimits();
  const items = [a, b];
  const exclusions = npsExclusions(items, limits);
  const { units } = limits;
  assert.ok(units > 0);
  assert.equal(npsExclusions(items, limits), exclusions);
  assert.equal(limits.units, units);
  assert.notEqual(npsExclusions([p], limits), exclusions);
});

test("countComparisons - a row that meets no other is not read", () => {
  const limits = new WorkedLimits({ maxRows: 1 });
  const row = { a: namedNode("urn:".padEnd(10_000, "a")) };
  limits.countComparisons(row, 0);
  assert.equal(limits.units, 1);
  limits.countComparisons(row, 1);
  assert.ok(limits.units > 100);
});

test("maxRows - every pattern of EXISTS counts", async () => {
  const engine = new WazooSparqlEngine({ store: new MemoryStore([]) });
  const values = Array.from({ length: 30 }, (_, index) => index).join(" ");
  const rows = `VALUES ?a { ${values} } VALUES ?b { ${values} }`;
  const none = "<urn:a> <urn:p> ?z";
  for (const pattern of [
    `{ ${none} } UNION`,
    `MINUS { ${none} }`,
    `OPTIONAL { ${none} }`,
  ]) {
    const patterns = (count: number): string =>
      `SELECT * { ${rows} FILTER EXISTS { ${pattern.repeat(count)} {} } }`;
    await engine.execute({ query: patterns(2), maxRows: 2000 });
    await rejected(
      () => engine.execute({ query: patterns(60), maxRows: 2000 }),
      SparqlLimitError,
    );
  }
});

test("triplesWork - counts what a triple builds, at every depth", () => {
  const blank = blankNode("x");
  const plain = triplesWork([{ subject: a, predicate: p, object: o }]);
  const withBlank = triplesWork([{ subject: blank, predicate: p, object: o }]);
  assert.ok(withBlank > plain);
  const depth = (levels: number): number => {
    let object: RdfQuadObject = o;
    for (let level = 0; level < levels; level++) {
      object = quad(blank, p, object);
    }
    return triplesWork([{ subject: a, predicate: p, object }]);
  };
  assert.ok(depth(1) - depth(0) > withBlank - plain);
  assert.equal(depth(10) - depth(0), 10 * (depth(1) - depth(0)));
});

test("maxRows - what a template fills in counts without a triple", async () => {
  const engine = new WazooSparqlEngine({ store: new MemoryStore([]) });
  const values = Array.from({ length: 30 }, (_, index) => index).join(" ");
  const where = `WHERE { VALUES ?a { ${values} } VALUES ?b { ${values} } }`;
  const term = (levels: number): string =>
    `${"<<( ?a <urn:p> ".repeat(levels)}?none${" )>>".repeat(levels)}`;
  for (const [form, triple] of [
    ["CONSTRUCT", "[] <urn:p> ?none ."],
    ["INSERT", "[] <urn:p> ?none ."],
    ["CONSTRUCT", `?a <urn:p> ${term(10)} .`],
    ["INSERT", `?a <urn:p> ${term(10)} .`],
    ["DELETE", `?none <urn:p> ${term(10).replace(/[?]\w+/g, "<urn:a>")} .`],
  ]) {
    const query = (count: number): string =>
      `${form} { ${triple.repeat(count)} } ${where}`;
    await engine.execute({ query: query(2), maxRows: 1000 });
    await rejected(
      () => engine.execute({ query: query(200), maxRows: 1000 }),
      SparqlLimitError,
    );
  }
});
