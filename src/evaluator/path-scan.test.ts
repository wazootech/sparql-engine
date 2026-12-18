import assert from "node:assert/strict";
import { test } from "node:test";
import { scanPathEntry } from "@/evaluator/path-scan.ts";
import { scanPathEntrySync } from "@/evaluator/path-scan-sync.ts";
import { pathSteps } from "@/evaluator/path-steps.ts";
import { pathStepsSync } from "@/evaluator/path-steps-sync.ts";
import type { PathEntry } from "@/evaluator/path-types.ts";
import type { BgpPattern, PropertyPath, SelectQuery } from "@/parser/ast.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";

const { namedNode, quad } = DataFactory;
const node = (name: string) => namedNode(`urn:${name}`);
const p = node("p");
// a leads to b and c, and both lead back, so a reaches itself two ways.
const quads = [
  quad(node("a"), p, node("b")),
  quad(node("a"), p, node("c")),
  quad(node("b"), p, node("a")),
  quad(node("c"), p, node("a")),
  quad(node("x"), node("q"), node("y")),
];

/** triple parses one triple pattern with a property path. */
function triple(pattern: string) {
  const query = new SparqlParser().parse(
    `PREFIX : <urn:> SELECT * { ${pattern} }`,
  ) as SelectQuery;
  const [block] = query.where ?? [];
  return (block as BgpPattern).triples[0]!;
}

/** pairs lists the distinct pairs of a scan as "subject object" names. */
function pairs(entry: PathEntry): string[] {
  const names = entry.pairs.map(
    (pair) => `${pair.subject.value.slice(4)} ${pair.object.value.slice(4)}`,
  );
  return [...new Set(names)].sort();
}

/** scanBoth scans a pattern with the async and the EXISTS scan, which must agree. */
async function scanBoth(pattern: string): Promise<string[]> {
  const { subject, predicate, object } = triple(pattern);
  const path = predicate as PropertyPath;
  const store = new MemoryStore(quads);
  const async = pairs(await scanPathEntry(store, path, subject, object));
  assert.deepStrictEqual(
    pairs(scanPathEntrySync(quads, path, subject, object)),
    async,
  );
  return async;
}

// <urn:z> is not in the graph. A sequence joins its steps on hidden variables,
// and a zero-length step between two variables matches only graph terms.
const scans: Array<[string, string[]]> = [
  ["?y (:p*/:p*) :z", []],
  [":z (:p*/:p*) ?y", []],
  [":z (:p*/:p?) ?y", []],
  [":z ((:p*/:p*)|:q) ?y", []],
  [":z (:p*/:p*)+ ?y", []],
  [":z (:p*/:p*)* ?y", ["z z"]],
  [":z (:p*/:p*) :z", ["z z"]],
  [":z (:p*/:p*/:p*) :z", []],
  [":z (:p*/(:p*/:p*)) :z", []],
  [":z :p* ?y", ["z z"]],
  ["?y :p* :z", ["z z"]],
  ["?y :q :y", ["x y"]],
  [":x :q ?y", ["x y"]],
  ["?y (:p*/:p*) :y", ["y y"]],
  ["?y (:p*/:q*) :y", ["x y", "y y"]],
  ["?y (:q*/:p*) :b", ["a b", "b b", "c b"]],
  [":a (:p*/:p*) ?y", ["a a", "a b", "a c"]],
];

for (const [pattern, expected] of scans) {
  test(`a path scan of ${pattern} gives ${JSON.stringify(expected)}`, async () => {
    assert.deepStrictEqual(await scanBoth(pattern), expected);
  });
}

/** stepsBoth walks a path from :a with both walkers, which must agree. */
async function stepsBoth(path: string): Promise<string[]> {
  const parsed = triple(`:a ${path} ?y`).predicate as PropertyPath;
  const store = new MemoryStore(quads);
  const scan = { store, limits: undefined };
  const ends = await pathSteps(scan, parsed, "forward", node("a"));
  const names = ends.map((end) => end.value.slice(4));
  const syncScan = { candidates: quads, limits: undefined };
  assert.deepStrictEqual(
    pathStepsSync(syncScan, parsed, "forward", node("a")).map((end) =>
      end.value.slice(4),
    ),
    names,
  );
  return names;
}

test("+ reaches its start once, even by two routes", async () => {
  assert.deepStrictEqual(await stepsBoth(":p+"), ["b", "c", "a"]);
  assert.deepStrictEqual(await stepsBoth("^:p+"), ["b", "c", "a"]);
  assert.deepStrictEqual(await stepsBoth("(:p|:p)+"), ["b", "c", "a"]);
});

test("* starts at the anchor and reaches each node once", async () => {
  assert.deepStrictEqual(await stepsBoth(":p*"), ["a", "b", "c"]);
  assert.deepStrictEqual(await stepsBoth("^:p*"), ["a", "b", "c"]);
});

test("a sequence keeps one end per route", async () => {
  assert.deepStrictEqual(await stepsBoth("(:p/:p)"), ["a", "a"]);
  assert.deepStrictEqual(await stepsBoth("(:q/:p)"), []);
});

test("alternatives preserve branch order and repeated routes", async () => {
  assert.deepStrictEqual(await stepsBoth(":p|:p"), ["b", "c", "b", "c"]);
});

test("zero-or-one returns the anchor only once even on a cycle", async () => {
  assert.deepStrictEqual(await stepsBoth("(:p/:p)?"), ["a"]);
  assert.deepStrictEqual(await stepsBoth(":p?"), ["a", "b", "c"]);
});

test("negated sets keep both directions when the endpoints coincide", async () => {
  assert.deepStrictEqual(await stepsBoth("!(:q|^:q)"), ["b", "c", "b", "c"]);
});
