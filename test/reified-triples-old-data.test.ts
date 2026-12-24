import assert from "node:assert/strict";
import { test } from "node:test";
import type { RdfQuadObject, RdfQuadSubject } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { isomorphicMultiset } from "./w3c/compare.ts";
import { quadRecords } from "./w3c/result-file.ts";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const PREFIXES = `PREFIX : <http://e/> PREFIX rdf: <${RDF}> `;
const node = (name: string) =>
  name.startsWith("_")
    ? DataFactory.blankNode(name)
    : DataFactory.namedNode(
        name === "reifies" ? RDF + name : `http://e/${name}`,
      );
const triple = (
  s: RdfQuadSubject | string,
  p: string,
  o: RdfQuadObject | string,
) =>
  DataFactory.quad(
    typeof s === "string" ? node(s) : s,
    DataFactory.namedNode(node(p).value),
    typeof o === "string" ? node(o) : o,
  );

async function run(store: MemoryStore, request: string) {
  return await new WazooSparqlEngine({ store }).execute({
    query: PREFIXES + request,
  });
}

/** removeUnnamed deletes the unnamed reifiers of a triple and all about them. */
const removeUnnamed = (term: string): string => `
  DELETE { ?q ?p ?o } WHERE {
    ?r rdf:reifies ${term} . ?q rdf:reifies ?t ; ?p ?o
    FILTER(isBlank(?r) && (sameTerm(SUBJECT(?t), ?r) || sameTerm(OBJECT(?t), ?r)))
  } ;
  DELETE { ?s ?p ?r } WHERE { ?r rdf:reifies ${term} . ?s ?p ?r FILTER(isBlank(?r)) } ;
  DELETE { ?r ?p ?o } WHERE { ?r rdf:reifies ${term} ; ?p ?o FILTER(isBlank(?r)) }`;
const REMOVE_INVALID = `
  DELETE { ?q rdf:reifies ?t }
  WHERE { ?q rdf:reifies ?t FILTER(isTRIPLE(SUBJECT(?t))) }`;

const spo = triple("s", "p", "o");
const abc = triple("a", "b", "c");
// The syntax, what version 0.5.20 stored for it, and how to remove that.
const OLD_DATA = [
  {
    syntax: ":s :p :o {| :a :b ; :c :d |}",
    stored: [
      spo,
      triple("_1", "reifies", spo),
      triple("_1", "a", "b"),
      triple("_2", "reifies", spo),
      triple("_2", "c", "d"),
    ],
    remove: removeUnnamed("<<( :s :p :o )>>"),
  },
  {
    syntax: ":s :p :o {| :a :b {| :c :d |} |}",
    stored: [
      spo,
      triple("_1", "reifies", spo),
      triple("_1", "a", "b"),
      triple("_2", "reifies", spo),
      triple("_3", "reifies", triple("_2", "a", "b")),
      triple("_3", "c", "d"),
    ],
    remove: removeUnnamed("<<( :s :p :o )>>"),
  },
  {
    syntax: ":s :p << :a :b :c >> {| :x :y |}",
    stored: [
      triple("s", "p", "_1"),
      triple("_1", "reifies", abc),
      triple("_2", "reifies", abc),
      triple("_3", "reifies", triple("s", "p", "_2")),
      triple("_3", "x", "y"),
    ],
    remove: removeUnnamed("<<( :a :b :c )>>"),
  },
  {
    syntax: "<< :s :p :o ~ :r >> :b :c ~ :q",
    stored: [
      triple("r", "reifies", spo),
      triple("r", "b", "c"),
      triple("q", "reifies", triple(spo, "b", "c")),
    ],
    remove: REMOVE_INVALID,
  },
  {
    syntax: ":s :p << :a :b :c ~ :r >> ~ :q",
    stored: [
      triple("r", "reifies", abc),
      triple("s", "p", "r"),
      triple("q", "reifies", triple("s", "p", abc)),
    ],
    remove: "DELETE DATA { :q rdf:reifies <<( :s :p <<( :a :b :c )>> )>> }",
  },
];

for (const { syntax, stored, remove } of OLD_DATA) {
  test(`old data can be replaced: ${syntax}`, async () => {
    const store = new MemoryStore(stored);
    const before = await run(store, `ASK { ${syntax} }`);
    assert.ok(before.kind === "ask" && !before.data.boolean);
    await run(store, `${remove} ; INSERT DATA { ${syntax} }`);
    const fresh = new MemoryStore();
    await run(fresh, `INSERT DATA { ${syntax} }`);
    const [actual, expected] = [store, fresh].map((source) =>
      quadRecords(source.getQuads(null, null, null, null)),
    );
    assert.ok(
      isomorphicMultiset(actual, expected),
      JSON.stringify(actual, null, 1),
    );
  });
}
