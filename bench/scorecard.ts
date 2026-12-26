// Counts what a fixed set of queries reads and builds, and compares it with
// bench/scorecard.json. Counts are exact, so any difference fails.
//   bun run scorecard           compare
//   bun run scorecard --write   keep the new counts
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { RdfStore } from "@/parser/rdf-terms.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";
import type { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { pagedStream, Rounds } from "./paged-stream.ts";
import { cases, type ScorecardCase } from "./scorecard-cases.ts";
import { buildStore, type DatasetName } from "./scorecard-data.ts";

const FILE = fileURLToPath(new URL("./scorecard.json", import.meta.url));
const PREFIX = "PREFIX : <urn:> ";

const KEYS = ["storeReads", "quadsRead", "rowsBuilt", "rounds"] as const;

/**
 * Counts is what one query did on one kind of store. Rounds are the requests that
 * waited for each other, at 1,000 quads for each. A MemoryStore has none.
 */
type Counts = Record<(typeof KEYS)[number], number>;

/**
 * STORES are the kinds of store: `lookup` streams like `stream`, and also has the
 * optional matchAny().
 */
const STORES = ["memory", "stream", "lookup"] as const;

type StoreKind = (typeof STORES)[number];

/** Score is one case: its number of answers, and its counts by store. */
type Score = { answers: number } & Record<StoreKind, Counts>;

type Scorecard = Record<string, Score>;

/** streaming hides everything but match(), as stores outside this repo do. */
function streaming(memory: MemoryStore, rounds: Rounds): RdfStore {
  const match: RdfStore["match"] = (...terms) =>
    pagedStream(memory.getQuads(...terms), rounds);
  return { match } as RdfStore;
}

/** lookingUp is a streaming store that also finds the quads of several terms. */
function lookingUp(memory: MemoryStore, rounds: Rounds): RdfStore {
  const matchAny: MatchAnyHook["matchAny"] = (
    subjects,
    predicate,
    objects,
    graph,
  ) =>
    pagedStream(
      (subjects ?? [null]).flatMap((subject) =>
        (objects ?? [null]).flatMap((object) =>
          memory.getQuads(subject, predicate, object, graph),
        ),
      ),
      rounds,
      Math.max(subjects?.length ?? 0, objects?.length ?? 0),
    );
  return Object.assign(streaming(memory, rounds), { matchAny });
}

/** storeOf wraps a world as one kind of store. */
function storeOf(kind: StoreKind, memory: MemoryStore, rounds: Rounds) {
  if (kind === "memory") return memory;
  return (kind === "stream" ? streaming : lookingUp)(memory, rounds);
}

async function countsOf(
  kind: StoreKind,
  memory: MemoryStore,
  query: string,
): Promise<Counts> {
  const rounds = new Rounds();
  const store = storeOf(kind, memory, rounds);
  const engine = new WazooSparqlEngine({ store });
  const { work } = await engine.explain({ query, analyze: true });
  const { storeReads, quadsRead, rowsBuilt } = work!;
  return { storeReads, quadsRead, rowsBuilt, rounds: rounds.count };
}

async function answersOf(store: RdfStore, query: string): Promise<number> {
  const result = await new WazooSparqlEngine({ store }).execute({ query });
  if (result.kind === "select") return result.data.results.bindings.length;
  return result.kind === "ask" && result.data.boolean ? 1 : 0;
}

async function score(item: ScorecardCase, memory: MemoryStore): Promise<Score> {
  const query = PREFIX + item.query;
  const answers = await answersOf(memory, query);
  for (const kind of STORES) {
    const store = storeOf(kind, memory, new Rounds());
    if ((await answersOf(store, query)) !== answers) {
      throw new Error(`${item.name}: ${kind} gives other answers than memory`);
    }
  }
  return {
    answers,
    memory: await countsOf("memory", memory, query),
    stream: await countsOf("stream", memory, query),
    lookup: await countsOf("lookup", memory, query),
  };
}

async function measure(): Promise<Scorecard> {
  const scorecard: Scorecard = {};
  const stores = new Map<DatasetName, MemoryStore>();
  for (const item of cases) {
    const memory = stores.get(item.data) ?? buildStore(item.data);
    stores.set(item.data, memory);
    if (item.name in scorecard) throw new Error(`${item.name}: used twice`);
    scorecard[item.name] = await score(item, memory);
  }
  return scorecard;
}

/** changesOf lists each count that differs, as `worse` or `better`. */
function changesOf(name: string, before?: Score, after?: Score): string[] {
  if (before === undefined) return [`new     ${name}`];
  if (after === undefined) return [`gone    ${name}`];
  const changes: string[] = [];
  if (before.answers !== after.answers) {
    changes.push(`ANSWERS ${name}: ${before.answers} -> ${after.answers}`);
  }
  for (const store of STORES) {
    for (const key of KEYS) {
      const [old, now] = [before[store][key], after[store][key]];
      if (old === now) continue;
      const verdict = now > old ? "worse  " : "better ";
      changes.push(`${verdict} ${name}, ${store} ${key}: ${old} -> ${now}`);
    }
  }
  return changes;
}

const after = await measure();
if (process.argv.includes("--write")) {
  writeFileSync(FILE, JSON.stringify(after, null, 2) + "\n");
  console.log(`Wrote ${Object.keys(after).length} cases to ${FILE}`);
} else {
  const before = JSON.parse(readFileSync(FILE, "utf8")) as Scorecard;
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes = [...names].flatMap((name) =>
    changesOf(name, before[name], after[name]),
  );
  console.log(changes.sort().join("\n") || `${names.size} cases unchanged`);
  if (changes.length > 0) {
    console.error(
      "\nThe scorecard changed. If that is intended, run `bun run scorecard --write`" +
        "\nand explain each worse count in the pull request (see docs/decisions.md).",
    );
    process.exit(1);
  }
}
