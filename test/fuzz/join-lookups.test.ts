import { BgpEvaluator } from "@/evaluator/bgp-evaluator.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";
import { DataFactory, termKey } from "@/term/mod.ts";
import fc from "fast-check";
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";

const { namedNode, blankNode, literal, quad, defaultGraph } = DataFactory;
const iri = (name: string): RdfTerm => namedNode(`http://e/${name}`);

const nodes: RdfTerm[] = ["a", "b", "c", "d"].map(iri);
const subjects = [...nodes, blankNode("x")];
const objects = [
  ...subjects,
  literal("1"),
  literal("1", "en"),
  literal("1", namedNode("http://www.w3.org/2001/XMLSchema#integer")),
  quad(iri("a"), iri("p"), iri("b")),
];
const graphs = [defaultGraph(), defaultGraph(), iri("g")];
const quads = fc.array(
  fc
    .tuple(
      fc.constantFrom(...subjects),
      fc.constantFrom(iri("p"), iri("q")),
      fc.constantFrom(...objects),
      fc.constantFrom(...graphs),
    )
    .map((terms) => quad(...terms)),
  // With fewer quads, a MemoryStore is hardly ever faster to look up in.
  { minLength: 5, maxLength: 80 },
);

const variable = fc.constantFrom("?s", "?t", "?u", "_:v");
const pattern = fc
  .tuple(
    fc.oneof({ weight: 4, arbitrary: variable }, fc.constantFrom(":a", ":b")),
    fc.constantFrom(":p", ":q", ":p", ":q", "?t", "?w"),
    fc.oneof(
      { weight: 4, arbitrary: variable },
      fc.constantFrom(":a", '"1"', '"1"@en', "1", "<<( ?u :p ?x )>>"),
    ),
  )
  .map((terms) => `${terms.join(" ")} .`);
const block = fc
  .array(pattern, { minLength: 2, maxLength: 4 })
  .map((patterns) => patterns.join(" "));
const before = fc.constantFrom(
  "",
  "VALUES ?s { :a :b }",
  "VALUES (?s ?t) { (:a UNDEF) (UNDEF 1) }",
  "OPTIONAL { :a :q ?t }",
);
const where = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(before, block).map((it) => it.join(" ")) },
  block.map((patterns) => `GRAPH :g { ${patterns} }`),
  block.map((patterns) => `GRAPH ?h { ${patterns} }`),
);

async function rows(
  store: RdfSource<RdfQuad>,
  query: string,
  longPattern?: number,
): Promise<string[]> {
  const parsed = new SparqlParser().parse(query);
  assert.ok(parsed.type === "query");
  const evaluator = new BgpEvaluator(store, { longPattern });
  const found = await evaluator.evaluateBgp(parsed.where ?? []);
  return found
    .map((row) =>
      Object.keys(row)
        .sort()
        .map((name) => `${name}=${termKey(row[name])}`)
        .join(" "),
    )
    .sort();
}

/** lookingUp is a store that returns every quad with one of the values, in any graph. */
function lookingUp(memory: MemoryStore): RdfSource<RdfQuad> & MatchAnyHook {
  const has = (terms: RdfTerm[] | null, term: RdfTerm): boolean =>
    terms === null || terms.some(({ value }) => value === term.value);
  return {
    match: (...terms) => memory.match(...terms),
    matchAny: (some, predicate, others): RdfStream<RdfQuad> =>
      new MemoryStream(
        memory
          .getQuads(null, predicate, null, null)
          .filter((it) => has(some, it.subject) && has(others, it.object)),
      ),
  };
}

/** decliningLong is the same store, which declines to look up two terms or more. */
function decliningLong(memory: MemoryStore): RdfSource<RdfQuad> & MatchAnyHook {
  const store = lookingUp(memory);
  return {
    ...store,
    matchAny: (some, predicate, others, graph) =>
      Math.max(some?.length ?? 0, others?.length ?? 0) > 1
        ? null
        : (store.matchAny?.(some, predicate, others, graph) ?? null),
  };
}

/** withoutPause is the same store, with streams that can only be closed. */
function withoutPause(memory: MemoryStore): RdfSource<RdfQuad> & MatchAnyHook {
  const store = lookingUp(memory);
  return {
    ...store,
    match: (...terms) => {
      const stream = memory.match(...terms);
      return Object.assign(stream, { pause: undefined, resume: undefined });
    },
  };
}

/**
 * Looking up the terms of a join must give the rows of reading every pattern in
 * full, whichever patterns count as long.
 */
test("joins give the same rows with and without lookups", async () => {
  const property = fc.asyncProperty(
    quads,
    where,
    fc.integer({ min: 1, max: 6 }),
    async (data, patterns, long) => {
      const query = `PREFIX : <http://e/> SELECT * { ${patterns} }`;
      const memory = new MemoryStore(data);
      const matchOnly = { match: memory.match.bind(memory) };
      const expected = await rows(matchOnly, query);
      const declining = { ...matchOnly, matchAny: () => null };
      for (const store of [
        memory,
        lookingUp(memory),
        withoutPause(memory),
        decliningLong(memory),
        declining,
      ]) {
        assert.deepEqual(await rows(store, query, long), expected);
      }
    },
  );
  const numRuns = Number(process.env.JOIN_LOOKUP_RUNS ?? 500);
  await fc.assert(property, { numRuns });
});
