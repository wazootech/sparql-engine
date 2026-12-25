import assert from "node:assert/strict";
import { test } from "node:test";
import { DataFactory, MemoryStore, WazooSparqlEngine } from "@/mod.ts";

const { namedNode, quad } = DataFactory;
const iri = (name: string) => namedNode(`urn:${name}`);

test("a join of nine patterns stays small from step to step", async () => {
  const store = new MemoryStore();
  const size = 500;
  for (let index = 0; index < size; index++) {
    const person = iri(`n${index}`);
    store.addQuad(quad(person, iri("e"), iri(`n${(index * 7 + 1) % size}`)));
    store.addQuad(quad(person, iri("f"), iri(`n${(index * 11 + 3) % size}`)));
  }
  store.addQuad(quad(iri("n1"), iri("start"), iri("n2")));
  const query = `PREFIX : <urn:> SELECT * {
    ?c :e ?d . ?g :f ?i . ?c :e ?f . ?a :e ?b . ?b :e ?c . ?x :e ?c .
    ?b :e ?g . ?b :f ?h . :n1 :start ?a }`;
  const engine = new WazooSparqlEngine({ store });
  const { work } = await engine.explain({ query, analyze: true });
  // One row for each pattern: nothing in this world joins with more.
  assert.equal(work?.rowsBuilt, 9);
});
