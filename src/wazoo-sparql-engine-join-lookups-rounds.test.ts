import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pagedStream, Rounds } from "../bench/paged-stream.ts";

/* Reads that wait for each other, reads of the same terms, and closed reads. */

const { namedNode, literal, quad } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);
const range = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const PREFIX = "PREFIX : <http://e/>";

/** paged is a store with matchAny() that answers in rounds. */
function paged(memory: MemoryStore) {
  const rounds = new Rounds();
  const count = { quads: 0 };
  const lookups: RdfTerm[][] = [];
  const give = (quads: RdfQuad[]) => {
    count.quads += quads.length;
    return pagedStream(quads, rounds);
  };
  const store = {
    match: (...terms: (RdfTerm | null)[]) =>
      pagedStream(memory.getQuads(...terms), rounds),
    matchAny: (
      subjects: RdfTerm[] | null,
      predicate: RdfTerm | null,
      objects: RdfTerm[] | null,
      graph: RdfTerm | null,
    ) => {
      lookups.push([...(subjects ?? []), ...(objects ?? [])]);
      return give(
        (subjects ?? [null]).flatMap((subject) =>
          (objects ?? [null]).flatMap((object) =>
            memory.getQuads(subject, predicate, object, graph),
          ),
        ),
      );
    },
  } as unknown as RdfStore;
  return { store, rounds, count, lookups };
}

async function rowCount(store: RdfStore, where: string): Promise<number> {
  const query = `${PREFIX} SELECT * { ${where} }`;
  const result = await new WazooSparqlEngine({ store }).execute({ query });
  assert.ok(result.kind === "select");
  return result.data.results.bindings.length;
}

test("lookups that do not need each other run together", async () => {
  const memory = new MemoryStore([
    quad(iri("a"), iri("has"), iri("s1")),
    ...range(12, (one) =>
      range(1500, (index) =>
        quad(iri(`s${index}`), iri(`p${one}`), literal(`${index}`)),
      ),
    ).flat(),
  ]);
  const { store, rounds } = paged(memory);
  const star = range(12, (one) => `?s :p${one} ?o${one}`).join(" . ");
  assert.equal(await rowCount(store, `:a :has ?s . ${star}`), 1);
  // The start of every pattern, and then all twelve lookups.
  assert.equal(rounds.count, 2);
});

test("a long chain of lookups does not wait for each step", async () => {
  const memory = new MemoryStore(
    range(1100, (index) =>
      range(10, (step) =>
        quad(
          iri(`t${step}_${index}`),
          iri(`step${step}`),
          iri(`t${step + 1}_${index}`),
        ),
      ),
    ).flat(),
  );
  const { store, rounds } = paged(memory);
  const steps = range(10, (step) => `?t${step} :step${step} ?t${step + 1}`);
  const where = steps.join(" . ").replace("?t0", ":t0_1");
  assert.equal(await rowCount(store, where), 1);
  assert.equal(rounds.count, 4);
});

test("a term that many patterns need is looked up once", async () => {
  const memory = new MemoryStore(
    range(4000, (index) => [
      quad(iri(`x${index}`), iri("in"), iri(index % 2 ? "hub" : `r${index}`)),
      quad(iri(`x${index}`), iri("name"), literal(`${index}`)),
    ]).flat(),
  );
  range(6, (one) => {
    memory.addQuad(quad(iri("a"), iri(`lead${one}`), iri("hub")));
    memory.addQuad(quad(iri("a"), iri(`lead${one}`), iri(`r${2 * one}`)));
  });
  // Each pattern needs "hub", which half of the quads have, and one more term.
  const where = range(
    6,
    (one) => `:a :lead${one} ?r${one} . ?x :in ?r${one}`,
  ).join(" . ");
  const { store, count, lookups } = paged(memory);
  assert.equal(await rowCount(store, where), 2000);
  const terms = lookups.flat().map(({ value }) => value);
  assert.equal(new Set(terms).size, terms.length);
  assert.ok(count.quads <= 4000, `${count.quads} quads looked up`);
});

test("a repeated term does not count when choosing a read in memory", async () => {
  const memory = new MemoryStore([
    ...range(4000, (index) =>
      quad(iri(`x${index}`), iri("in"), iri(index < 3000 ? "hub" : "r")),
    ),
    quad(iri("a"), iri("one"), iri("hub")),
    quad(iri("a"), iri("two"), iri("hub")),
    quad(iri("a"), iri("two"), iri("r")),
  ]);
  const plan = await new WazooSparqlEngine({ store: memory }).explain({
    query: `${PREFIX} SELECT * { :a :one ?r ; :two ?t . ?x :in ?r ; :in ?t }`,
    analyze: true,
  });
  assert.equal(plan.work?.quadsRead, 4000 + 3);
});

test("quads that a store adds to a lookup are not kept twice", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri(`x${index}`), iri("is"), iri("y"))),
    quad(iri("last"), iri("is"), literal("1")),
    quad(iri("last"), iri("is"), literal("1", "en")),
    quad(iri("a"), iri("one"), literal("1")),
    quad(iri("a"), iri("two"), literal("1", "en")),
  ]);
  const { store } = paged(memory);
  // Like D1RdfjsStore, this one finds every term with the same text.
  Object.assign(store, {
    matchAny: (_: unknown, predicate: RdfTerm, objects: RdfTerm[]) =>
      new MemoryStream(
        memory
          .getQuads(null, predicate, null, null)
          .filter((it) =>
            objects.some((term) => term.value === it.object.value),
          ),
      ),
  });
  const where = ":a :one ?s ; :two ?t . ?p :is ?s . ?q :is ?t";
  assert.equal(await rowCount(store, where), 1);
});

test("a lookup waits for terms that another one is reading", async () => {
  const memory = new MemoryStore([
    ...range(2500, (index) => quad(iri("hub"), iri("in"), iri(`g${index}`))),
    ...range(8000, (index) => quad(iri(`x${index}`), iri("in"), iri("g7"))),
    ...["hub", "x1"].map((name) => quad(iri("a"), iri("one"), iri(name))),
    ...["hub", "x2"].map((name) => quad(iri("a"), iri("two"), iri(name))),
  ]);
  const { store } = paged(memory);
  const where = ":a :one ?s ; :two ?t . ?s :in ?g . ?t :in ?g";
  assert.equal(await rowCount(store, where), 2500 + 3);
});

test("a lookup in memory keeps the constant of its pattern", async () => {
  const memory = new MemoryStore([
    ...range(1200, (index) => quad(iri(`s${index}`), iri("type"), iri("T"))),
    quad(iri("s1"), iri("type"), iri("U")),
    quad(iri("g"), iri("has"), iri("s1")),
  ]);
  assert.equal(await rowCount(memory, ":g :has ?x . ?x :type :T"), 1);
  assert.equal(await rowCount(memory, ":s1 :type ?t . ?x :type ?t"), 1201);
  range(1200, (index) =>
    memory.addQuad(quad(iri("me"), iri("likes"), iri(`s${index}`))),
  );
  memory.addQuad(quad(iri("other"), iri("likes"), iri("s1")));
  assert.equal(await rowCount(memory, ":g :has ?x . :me :likes ?x"), 1);
});

test("a lookup leaves out quads with another subject", async () => {
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri("me"), iri("likes"), iri(`x${index}`))),
    quad(iri("a"), iri("k"), iri("x1400")),
    quad(iri("other"), iri("likes"), iri("x1400")),
  ]);
  const { store } = paged(memory);
  // This store ignores the subject.
  Object.assign(store, {
    matchAny: (_: unknown, predicate: RdfTerm, objects: RdfTerm[]) =>
      new MemoryStream(
        objects.flatMap((term) => memory.getQuads(null, predicate, term, null)),
      ),
  });
  assert.equal(await rowCount(store, ":a :k ?x . :me :likes ?x"), 1);
});

test("a triple term is never looked up", async () => {
  const term = quad(iri("s"), iri("p"), iri("o"));
  const memory = new MemoryStore([
    ...range(1500, (index) => quad(iri(`x${index}`), iri("says"), iri("y"))),
    quad(iri("a"), iri("k"), term),
    quad(iri("last"), iri("says"), term),
  ]);
  const { store, lookups } = paged(memory);
  assert.equal(await rowCount(store, ":a :k ?t . ?x :says ?t"), 1);
  assert.deepEqual(lookups, []);
});

test("paused reads are closed on an early end, an abort and a timeout", async () => {
  const memory = new MemoryStore(
    range(1500, (index) => [
      quad(iri(`x${index}`), iri("p"), iri("o")),
      quad(iri(`x${index}`), iri("q"), iri("o")),
    ]).flat(),
  );
  memory.addQuad(quad(iri("a"), iri("k"), iri("x1")));
  for (const end of ["early", "abort", "timeout"] as const) {
    const open = new Set<MemoryStream>();
    class Open extends MemoryStream {
      public override destroy(): void {
        open.delete(this);
        super.destroy();
      }
    }
    const controller = new AbortController();
    const store = {
      match: (...terms: (RdfTerm | null)[]) => {
        const stream = new Open(memory.getQuads(...terms));
        open.add(stream);
        stream.on("end", () => open.delete(stream));
        return stream;
      },
      // A store that never answers, while the patterns wait.
      matchAny: () => {
        assert.equal(open.size, 2);
        if (end === "abort") setTimeout(() => controller.abort(), 1);
        return { on: () => {} };
      },
    } as unknown as RdfStore;
    const start = end === "early" ? ":nobody" : ":a";
    const running = new WazooSparqlEngine({ store }).execute({
      query: `${PREFIX} SELECT * { ${start} :k ?x . ?x :p ?y ; :q ?z }`,
      timeoutMs: end === "timeout" ? 30 : 5000,
      signal: controller.signal,
    });
    if (end === "early") await running;
    else await assert.rejects(running);
    assert.equal(open.size, 0, end);
  }
});
