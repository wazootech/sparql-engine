import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";

const { namedNode, literal, quad } = DataFactory;
const iri = (name: string): RdfTerm => namedNode(`http://e/${name}`);
const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/**
 * people have a type, a name, one of 50 teams, and know one of the first 1,000. A
 * quarter is on call.
 */
export function people(count: number): RdfQuad[] {
  const quads: RdfQuad[] = [];
  for (let index = 0; index < count; index++) {
    const person = iri(`p${index}`);
    quads.push(
      quad(person, namedNode(TYPE), iri("Person")),
      quad(person, iri("name"), literal(`N${index}`)),
      quad(person, iri("team"), iri(`team${index % 50}`)),
      quad(person, iri("knows"), iri(`p${(index * 7) % 1000}`)),
    );
    if (index % 4 === 0) {
      quads.push(quad(person, iri("on"), iri("call")));
    }
  }
  return quads;
}

/** short names a term by the end of its IRI, and any term as "?". */
export const short = (term: RdfTerm | null): string =>
  term === null ? "?" : term.value.replace(/^.*[/#]/, "") || "default";

const list = (terms: RdfTerm[] | null): string =>
  terms === null || terms.length === 1
    ? short(terms && terms[0])
    : `[${terms.length}]`;

/** StreamWithLimit counts the quads that are taken before the stream is closed. */
class StreamWithLimit extends MemoryStream {
  public constructor(
    quads: RdfQuad[],
    private readonly closed: () => void,
  ) {
    super(quads);
  }
  public destroy(): void {
    this.closed();
  }
}

/** Counted is a store that lists its reads. */
export interface Counted {
  reads: string[];
  run(query: string): Promise<number>;
}

/** counted lists the reads of a store, each with its quads. `accepts` is false for one that declines. */
export function counted(
  memory: MemoryStore,
  accepts?: boolean,
  options = {},
): Counted {
  const reads: string[] = [];
  const note = (name: string, quads: RdfQuad[]): MemoryStream => {
    const index = reads.push(`${name} ${quads.length}`) - 1;
    return new StreamWithLimit(quads, () => {
      reads[index] = `${name} stopped`;
    });
  };
  const store = {
    match: (...terms: (RdfTerm | null)[]) =>
      note(
        `match ${terms.slice(0, 3).map(short).join(" ")}`,
        memory.getQuads(...terms),
      ),
    ...(accepts !== undefined && {
      matchAny: (
        subjects: RdfTerm[] | null,
        predicate: RdfTerm | null,
        objects: RdfTerm[] | null,
        graph: RdfTerm | null,
      ) => {
        const name = [list(subjects), short(predicate), list(objects)];
        if (!accepts) {
          reads.push(`declined ${name.join(" ")}`);
          return null;
        }
        const quads = (subjects ?? [null]).flatMap((subject) =>
          (objects ?? [null]).flatMap((object) =>
            memory.getQuads(subject, predicate, object, graph),
          ),
        );
        return note(`matchAny ${name.join(" ")}`, quads);
      },
    }),
  } as unknown as RdfStore;
  const engine = new WazooSparqlEngine({ store, ...options });
  return {
    reads,
    run: async (query) => {
      const result = await engine.execute({
        query: `PREFIX : <http://e/> ${query}`,
      });
      assert.ok(result.kind === "select");
      return result.data.results.bindings.length;
    },
  };
}
