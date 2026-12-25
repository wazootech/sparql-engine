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
import { MemoryStream } from "@/store/quad-stream.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { cases, type ScorecardCase } from "./scorecard-cases.ts";
import { buildStore, type DatasetName } from "./scorecard-data.ts";

const FILE = fileURLToPath(new URL("./scorecard.json", import.meta.url));
const PREFIX = "PREFIX : <urn:> ";

/** Counts is what one query did on one kind of store. */
type Counts = Record<"storeReads" | "quadsRead" | "rowsBuilt", number>;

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
function streaming(memory: MemoryStore): RdfStore {
  const match: RdfStore["match"] = (subject, predicate, object, graph) =>
    new MemoryStream(
      memory.getQuads(
        subject ?? null,
        predicate ?? null,
        object ?? null,
        graph ?? null,
      ),
    ) as unknown as ReturnType<RdfStore["match"]>;
  return { match } as RdfStore;
}

/** lookingUp is a streaming store that also finds the quads of several terms. */
function lookingUp(memory: MemoryStore): RdfStore {
  const matchAny: MatchAnyHook["matchAny"] = (
    subjects,
    predicate,
    objects,
    graph,
  ) =>
    new MemoryStream(
      (subjects ?? [null]).flatMap((subject) =>
        (objects ?? [null]).flatMap((object) =>
          memory.getQuads(subject, predicate, object, graph),
        ),
      ),
    );
  return Object.assign(streaming(memory), { matchAny });
}

async function countsOf(store: RdfStore, query: string): Promise<Counts> {
  const engine = new WazooSparqlEngine({ store });
  const { work } = await engine.explain({ query, analyze: true });
  if (work === undefined) throw new Error("explain gave no counts");
  return { ...work };
}

async function answersOf(store: RdfStore, query: string): Promise<number> {
  const result = await new WazooSparqlEngine({ store }).execute({ query });
  if (result.kind === "select") return result.data.results.bindings.length;
  return result.kind === "ask" && result.data.boolean ? 1 : 0;
}

async function score(item: ScorecardCase, memory: MemoryStore): Promise<Score> {
  const query = PREFIX + item.query;
  const stores: Record<StoreKind, RdfStore> = {
    memory,
    stream: streaming(memory),
    lookup: lookingUp(memory),
  };
  const answers = await answersOf(memory, query);
  for (const kind of STORES) {
    if ((await answersOf(stores[kind], query)) !== answers) {
      throw new Error(`${item.name}: ${kind} gives other answers than memory`);
    }
  }
  return {
    answers,
    memory: await countsOf(stores.memory, query),
    stream: await countsOf(stores.stream, query),
    lookup: await countsOf(stores.lookup, query),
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
    for (const key of ["storeReads", "quadsRead", "rowsBuilt"] as const) {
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
