import { SolutionTerms } from "@/evaluator/solution-terms.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { KnownTerms } from "@/evaluator/known-terms.ts";
import { PatternSource } from "@/evaluator/pattern-source.ts";
import { entryOf } from "@/evaluator/pattern-start.ts";
import { readWithLookups } from "@/evaluator/read-with-lookups.ts";
import { RunningReads } from "@/evaluator/running-reads.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import { DataFactory, termKey } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pagedStream, Rounds } from "../../bench/paged-stream.ts";

/* How the reads of a block are planned, started, counted and closed. */

const { literal, namedNode, quad, variable } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);
const range = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const pattern = (from: RdfTerm, by: string, to: RdfTerm) =>
  ({ subject: from, predicate: iri(by), object: to }) as Triple;
const [x, y, z] = [variable("x"), variable("y"), variable("z")];
const PAGE = 1000;

/** Request is one read that a store was asked for, and the quads it gave. */
interface Request {
  readonly by: string;
  /** terms is how many were looked up, or 0 for a whole pattern. */
  readonly terms: number;
  given: number;
}

/** watched is a store with pages that lists what it was asked for. */
function watched(quads: RdfQuad[]) {
  const memory = new MemoryStore(quads);
  const rounds = new Rounds();
  const requests: Request[] = [];
  const give = (by: RdfTerm | null, terms: number, found: RdfQuad[]) => {
    const request = { by: by!.value.slice(9), terms, given: 0 };
    requests.push(request);
    const stream = pagedStream(found, rounds);
    const on = stream.on.bind(stream);
    stream.on = ((event: string, listener: (quad: unknown) => void) =>
      on(event, (item: unknown) => {
        if (event === "data") request.given++;
        listener(item);
      })) as typeof stream.on;
    return stream;
  };
  const store: RdfSource<RdfQuad> & MatchAnyHook = {
    match: (from, by, to, graph) =>
      give(by ?? null, 0, memory.getQuads(from, by, to, graph)),
    matchAny: (from, by, to, graph) => {
      const found = (from ?? [null]).flatMap((subject) =>
        (to ?? [null]).flatMap((object) =>
          memory.getQuads(subject, by, object, graph),
        ),
      );
      return give(by, Math.max(from?.length ?? 0, to?.length ?? 0), found);
    },
  };
  return { store, requests, rounds };
}

test("a scan waits for a lookup by object that has more pages", async () => {
  const { store, requests } = watched([
    quad(iri("a"), iri("has"), iri("hub")),
    quad(iri("a"), iri("has"), iri("hub2")),
    ...range(4500, (index) => {
      const hub = index % 3 ? "b" : index % 2 ? "hub" : "hub2";
      return quad(
        iri(`x${index % 3 ? index : index % 900}`),
        iri("in"),
        iri(hub),
      );
    }),
    ...range(20_000, (index) =>
      quad(iri(`x${index}`), iri("name"), literal(`${index}`)),
    ),
  ]);
  const block = [
    pattern(iri("a"), "has", y),
    pattern(x, "name", z),
    pattern(x, "in", y),
  ];
  await readWithLookups(store, block, [{}], PAGE);
  const names = requests.filter(({ by }) => by === "name");
  assert.deepEqual(
    names.map(({ terms }) => terms),
    [0, 300],
  );
  assert.equal(names[0].given, PAGE);
});

test("of two lookups by object, the one with fewer terms is first", async () => {
  const { store, requests } = watched([
    ...range(300, (index) => quad(iri("a"), iri("many"), iri(`m${index}`))),
    quad(iri("a"), iri("one"), iri("o1")),
    ...range(9000, (index) => [
      quad(iri(`x${index}`), iri("p"), iri(`m${index}`)),
      quad(iri(`x${index}`), iri("q"), iri(`o${index}`)),
    ]).flat(),
  ]);
  const block = [
    pattern(iri("a"), "many", y),
    pattern(iri("a"), "one", z),
    pattern(x, "p", y),
    pattern(x, "q", z),
  ];
  await readWithLookups(store, block, [{}], PAGE);
  const lookups = requests.filter(({ terms }) => terms > 0);
  assert.deepEqual(
    lookups.map(({ by, terms }) => [by, terms]),
    [
      ["q", 1],
      ["p", 1],
    ],
  );
});

test("a lookup has at most 5,000 terms, and no more than quads were read", async () => {
  const size = 12_000;
  const quads = range(size, (index) =>
    quad(iri(`x${index}`), iri("name"), literal(`${index}`)),
  );
  for (const [terms, given] of [
    [1000, 1000],
    [1001, 2000],
    [5000, 5000],
    [5001, size],
  ]) {
    const { store, requests } = watched(quads);
    // None of them is in the first 6,000 quads.
    const bindings = range(terms, (index) => ({ x: iri(`x${6000 + index}`) }));
    await readWithLookups(store, [pattern(x, "name", y)], bindings, PAGE);
    const lookup = { by: "name", terms, given: terms };
    assert.deepEqual(requests, [
      { by: "name", terms: 0, given },
      ...(given === size ? [] : [lookup]),
    ]);
  }
});

test("a slow lookup does not hold up the patterns that wait", async () => {
  const { store, rounds } = watched([
    quad(iri("a"), iri("has"), iri("hub")),
    ...range(20_000, (index) =>
      quad(
        iri(`x${index}`),
        iri("in"),
        iri(index % 5 < 2 ? "hub" : `${index}`),
      ),
    ),
    ...range(20_000, (index) =>
      quad(iri(`z${index}`), iri("name"), iri(`x${index}`)),
    ),
  ]);
  const block = [
    pattern(iri("a"), "has", y),
    pattern(x, "in", y),
    pattern(z, "name", x),
  ];
  await readWithLookups(store, block, [{}], PAGE);
  // One page to start, two that the last pattern waits, and its other 19.
  assert.equal(rounds.count, 22);
});

test("without solutions so far, nothing more is read", async () => {
  const { store, requests } = watched(
    range(5000, (index) => quad(iri(`x${index}`), iri("in"), iri("hub"))),
  );
  await readWithLookups(store, [pattern(x, "in", y)], [], PAGE);
  assert.deepEqual(requests, [{ by: "in", terms: 0, given: PAGE }]);
});

test("a lookup that fails or never ends is closed", async () => {
  for (const ends of ["fails", "is stopped"]) {
    const { store } = watched([
      quad(iri("a"), iri("has"), iri("x1")),
      quad(iri("a"), iri("likes"), iri("x1")),
      ...range(3000, (index) => [
        quad(iri(`x${index}`), iri("in"), iri("hub")),
        quad(iri(`x${index}`), iri("name"), iri("n")),
      ]).flat(),
    ]);
    const closed: string[] = [];
    store.matchAny = (_from, by) => {
      const stream = new MemoryStream([]);
      const name = by!.value.slice(9);
      const listeners = new Map<string, (error?: Error) => void>();
      stream.on = ((event: string, listener: () => void) => {
        listeners.set(event, listener);
        if (event === "error" && name === "in" && ends === "fails") {
          queueMicrotask(() => listeners.get("error")!(new Error("lost")));
        }
        if (event === "end" && name === "in" && ends !== "fails") {
          queueMicrotask(listener);
        }
        return stream;
      }) as typeof stream.on;
      stream.destroy = () => closed.push(name);
      return stream;
    };
    const block = [
      pattern(iri("a"), "has", x),
      pattern(iri("a"), "likes", z),
      pattern(x, "in", y),
      pattern(z, "name", variable("n")),
    ];
    const read = readWithLookups(store, block, [{}], PAGE);
    if (ends === "fails") await assert.rejects(read, /lost/);
    else await read;
    assert.ok(closed.includes("name"), ends);
  }
});

test("running reads count pages from when they start, and never lose one", async () => {
  const running = new RunningReads();
  const give = (index: number, pages: number) =>
    running.start({ index, lookup: null }, (onPage) => {
      range(pages, onPage);
      return Promise.resolve([]);
    });
  give(0, 3);
  give(1, 0);
  // The pages came before anyone waited for them.
  await running.next();
  const finished = await Promise.race([running.next(), running.next()]).catch(
    () => null,
  );
  assert.ok(finished);
  assert.equal(running.pages, 4);
  give(2, 0);
  await running.next();
  assert.equal(running.pages, 5);
  // A read that is behind does not count again what another one gave.
  let late = () => {};
  running.start({ index: 3, lookup: null }, (onPage) => {
    late = onPage;
    return new Promise(() => {});
  });
  give(4, 2);
  late();
  assert.equal(running.pages, 7);
});

test("patterns that share a scan count its quads once each", async () => {
  const quads = range(9000, (index) =>
    quad(iri(`x${index}`), iri("p"), iri(`o${index}`)),
  );
  let counted = 0;
  const keysOf = (from: number) => {
    const keys = new Map(
      range(5000, (index) => [
        termKey(quads[from + index].subject),
        quads[0].subject,
      ]),
    );
    const has = keys.has.bind(keys);
    keys.has = (key) => (counted++, has(key));
    return keys;
  };
  const { store } = watched(quads);
  const source = new PatternSource(store, pattern(x, "p", y), PAGE);
  const [first, second] = [keysOf(0), keysOf(4000)];
  for (let page = 0; page < 9; page++) {
    await source.readPage();
    source.hitsOf("subject", first);
    source.hitsOf("subject", second);
    source.hitsOf("object", second);
  }
  assert.equal(source.hitsOf("subject", first), 5000);
  assert.equal(source.hitsOf("subject", second), 5000);
  assert.equal(source.hitsOf("object", second), 0);
  assert.equal(counted, 3 * quads.length);
});

test("known terms and the quads that have them stay up to date", async () => {
  const quads = range(4, (index) =>
    quad(iri(`x${index}`), iri("p"), literal(`${index}`)),
  );
  const known = new KnownTerms(new SolutionTerms([{}], null));
  const leave = (count: number) => {
    const candidates = quads.slice(0, count);
    known.narrow(entryOf(pattern(x, "p", y), { candidates }));
  };
  leave(3);
  assert.equal(known.of("x", "subject")!.length, 3);
  assert.deepEqual(known.of("y", "subject"), []);
  const store = { match: () => new MemoryStream(quads) };
  const source = new PatternSource(store, pattern(x, "p", y), 10);
  await source.readPage();
  assert.equal(source.hitsOf("subject", known.keysOf("x")!), 3);
  leave(1);
  assert.deepEqual(known.of("x", "subject"), [iri("x0")]);
  assert.equal(source.hitsOf("subject", known.keysOf("x")!), 1);
  assert.equal(known.keysOf("y")!.has(termKey(literal("0"))), true);
});
