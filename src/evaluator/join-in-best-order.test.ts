import assert from "node:assert/strict";
import { test } from "node:test";
import { DataFactory, MemoryStore, WazooSparqlEngine } from "@/mod.ts";

const { namedNode, quad } = DataFactory;
const PATTERNS = 5;

/** randomFrom gives the same numbers from 0 up to 1 for the same seed. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

/** randomStore links 40 things. A skew above 1 makes a few of them busy. */
function randomStore(random: () => number): MemoryStore {
  const store = new MemoryStore();
  const thing = (skew: number) =>
    namedNode(`urn:n${Math.floor(40 * random() ** skew)}`);
  for (let predicate = 0; predicate < 4; predicate++) {
    const count = [15, 40, 80][Math.floor(random() * 3)]!;
    const [from, to] = [1 + 2 * random(), 1 + 2 * random()];
    for (let index = 0; index < count; index++) {
      store.addQuad(
        quad(thing(from), namedNode(`urn:p${predicate}`), thing(to)),
      );
    }
  }
  return store;
}

/** randomPatterns grows a tree of variables, sometimes with a loop or a constant. */
function randomPatterns(random: () => number): string[] {
  const below = (limit: number) => Math.floor(random() * limit);
  return Array.from({ length: PATTERNS }, (_, index) => {
    const known = `?v${below(index + 1)}`;
    const other =
      random() < 0.15
        ? `<urn:n${below(10)}>`
        : `?v${random() < 0.15 ? below(index + 1) : index + 1}`;
    const ends = random() < 0.5 ? [known, other] : [other, known];
    return `${ends[0]} <urn:p${below(4)}> ${ends[1]}`;
  });
}

/**
 * fewestRows is what the best of all orders builds. A join of some patterns has
 * the same rows in any order, so it needs the size of each set, not each order.
 */
async function fewestRows(store: MemoryStore, patterns: string[]) {
  const engine = new WazooSparqlEngine({ store });
  const fewest = [0];
  for (let set = 1; set < 2 ** patterns.length; set++) {
    const joined = patterns.filter((_, index) => set & (1 << index));
    const result = await engine.execute({
      query: `SELECT * { ${joined.join(" . ")} }`,
    });
    assert.ok(result.kind === "select");
    const size = result.data.results.bindings.length;
    const before = patterns.flatMap((_, index) =>
      set & (1 << index) ? [fewest[set ^ (1 << index)]!] : [],
    );
    fewest.push(size + Math.min(...before));
  }
  return fewest.at(-1)!;
}

async function rowsBuilt(engine: WazooSparqlEngine, patterns: string[]) {
  const query = `SELECT * { ${patterns.join(" . ")} }`;
  const { work } = await engine.explain({ query, analyze: true });
  return work!.rowsBuilt;
}

test("joins build few more rows than in the best of all orders", async () => {
  let [built, best] = [0, 0];
  for (let seed = 1; seed <= 25; seed++) {
    const random = randomFrom(seed * 7919);
    const store = randomStore(random);
    const patterns = randomPatterns(random);
    const fewest = await fewestRows(store, patterns);
    const rows = await rowsBuilt(new WazooSparqlEngine({ store }), patterns);
    // Groups that share no variable are joined apart, which no order can do, so
    // it can also build fewer.
    assert.ok(rows <= 2 * fewest + 20, `seed ${seed}: ${rows}, not ${fewest}`);
    built += rows;
    best += fewest;
  }
  assert.ok(built <= 1.05 * best, `${built} rows, and ${best} at best`);
});

test("the rest is planned again from the real rows", async () => {
  // The only person who is picked lives in the busy place, which no estimate
  // can see before the join.
  const facts = [
    ["x0", "is", "picked"],
    ["x0", "likes", "a"],
    ["x0", "likes", "b"],
  ];
  for (let index = 0; index < 100; index++) {
    facts.push([`x${index}`, "lives", index === 0 ? "busy" : `y${index}`]);
    facts.push(["busy", "has", `z${index}`]);
  }
  const store = new MemoryStore();
  for (const [subject, predicate, object] of facts) {
    const terms = [subject, predicate, object].map((name) =>
      namedNode(`urn:${name}`),
    );
    store.addQuad(quad(terms[0]!, terms[1]!, terms[2]!));
  }
  const patterns = [
    "?x <urn:is> <urn:picked>",
    "?x <urn:lives> ?y",
    "?y <urn:has> ?z",
    "?x <urn:likes> ?w",
  ];
  // 1, 1 and 2 rows before the 200 answers. Taking ?z before ?w builds 302.
  const rows = await rowsBuilt(new WazooSparqlEngine({ store }), patterns);
  assert.equal(rows, 204);
});

/** links gives things of one letter a link each to one of another. */
function links(
  store: MemoryStore,
  from: string,
  name: string,
  to: string,
  count = 20,
) {
  for (let index = 0; index < count; index++) {
    store.addQuad(
      quad(
        namedNode(`urn:${from}${index}`),
        namedNode(`urn:${name}`),
        namedNode(`urn:${to}${index}`),
      ),
    );
  }
}

test("groups that share no variable don't multiply until the end", async () => {
  const store = new MemoryStore();
  links(store, "a", "p", "b");
  links(store, "b", "q", "c");
  const engine = new WazooSparqlEngine({ store });
  const patterns = ["?a <urn:p> ?b", "?b <urn:q> ?c"];
  const others = ["?x <urn:p> ?y", "?y <urn:q> ?z"];
  // 20 and 20 rows in each group, then the 400 answers.
  assert.equal(await rowsBuilt(engine, [...patterns, ...others]), 480);
  // A pattern on its own joins with the others at the end.
  assert.equal(await rowsBuilt(engine, [...patterns, others[0]!]), 440);
});

test("a group without rows ends the join", async () => {
  const store = new MemoryStore();
  links(store, "a", "p", "b");
  links(store, "b", "q", "c");
  links(store, "d", "r", "e");
  const engine = new WazooSparqlEngine({ store });
  const patterns = ["?a <urn:p> ?b", "?b <urn:q> ?c"];
  const none = ["<urn:d1> <urn:r> ?x", "?x <urn:p> ?y"];
  assert.equal(await rowsBuilt(engine, [...patterns, ...none]), 1);
  const missing = ["?x <urn:missing> ?y"];
  assert.equal(await rowsBuilt(engine, [...patterns, ...missing]), 0);
});

test("a busy group doesn't go on while another turns out to be empty", async () => {
  const store = new MemoryStore();
  for (const [from, name, to] of ["apb", "bqc", "crd", "dse"]) {
    links(store, from!, name!, to!);
  }
  links(store, "x", "u", "y", 30);
  links(store, "z", "w", "x", 30);
  const engine = new WazooSparqlEngine({ store });
  const busy = [
    "?a <urn:p> ?b",
    "?b <urn:q> ?c",
    "?c <urn:r> ?d",
    "?d <urn:s> ?e",
  ];
  const none = ["?x <urn:u> ?y", "?y <urn:w> ?z"];
  // 20 rows of the busy group, then 30 of the other before it has none.
  assert.equal(await rowsBuilt(engine, [...busy, ...none]), 50);
});

test("small groups are combined first", async () => {
  const store = new MemoryStore();
  links(store, "a", "p", "b");
  links(store, "b", "q", "c");
  links(store, "d", "r", "e", 2);
  links(store, "e", "s", "f", 2);
  const engine = new WazooSparqlEngine({ store });
  const query = [
    "?a <urn:p> ?b",
    "?b <urn:q> ?c",
    "?i <urn:p> ?j",
    "?j <urn:q> ?k",
  ];
  const few = ["?d <urn:r> ?e", "?e <urn:s> ?f"];
  // 84 rows in the groups, then 2 x 20 and the 800 answers.
  assert.equal(await rowsBuilt(engine, [...query, ...few]), 924);
});

test("explain without analyze shows an order and joins nothing", async () => {
  const random = randomFrom(7919);
  const engine = new WazooSparqlEngine({ store: randomStore(random) });
  const query = `SELECT * { ${randomPatterns(random).join(" . ")} }`;
  const { patterns } = await engine.explain({ query });
  assert.equal(patterns.length, PATTERNS);
  for (const { estimatedRows, rows } of patterns) {
    assert.ok(estimatedRows !== null && estimatedRows >= 0);
    assert.equal(rows, undefined);
  }
});
