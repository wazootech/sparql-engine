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

/** rowsBuilt runs a query over [subject, predicate, object] facts. */
async function rowsBuilt(facts: string[][], body: string) {
  const store = new MemoryStore();
  for (const [subject, predicate, object] of facts) {
    store.addQuad(quad(iri(subject!), iri(predicate!), iri(object!)));
  }
  const query = `PREFIX : <urn:> SELECT * { ${body} }`;
  const engine = new WazooSparqlEngine({ store });
  return (await engine.explain({ query, analyze: true })).work?.rowsBuilt;
}

/** project has 10 tasks with a file each, and three kinds of things linked to all files. */
const project: string[][] = [["me", "works", "p"]];
for (let index = 0; index < 10; index++) {
  project.push(
    ["p", "task", `y${index}`],
    [`y${index}`, "file", `z${index}`],
    [`y${index}`, "state", `s${index}`],
    [`z${index}`, "wants", `s${(index + 1) % 10}`],
  );
  for (const kind of index < 9 ? ["0", "1", "2"] : []) {
    project.push([`a${kind}_${index}`, "tag", `t${kind}`]);
    for (let file = 0; file < 10; file++) {
      project.push([`a${kind}_${index}`, `on${kind}`, `z${file}`]);
    }
  }
}

/** projectQuery finds nothing: no file wants the state of its own task. */
const projectQuery = `:me :works ?p . ?p :task ?y . ?y :file ?z .
  ?y :state ?s . ?z :wants ?s . ?a0 :tag :t0 . ?a0 :on0 ?z .
  ?a1 :tag :t1 . ?a1 :on1 ?z . ?a2 :tag :t2 . ?a2 :on2 ?z`;

test("a large join doesn't pair patterns that share no variable", async () => {
  // One row for the project, then ten each for its tasks, files and states.
  assert.equal(await rowsBuilt(project, projectQuery), 31);
});

test("blank nodes connect patterns as variables do", async () => {
  const query = projectQuery.replaceAll("?y", "_:y").replaceAll("?z", "_:z");
  assert.equal(await rowsBuilt(project, query), 31);
});

test("a variable predicate connects patterns too", async () => {
  const facts = [["me", "uses", "link"]];
  for (let index = 0; index < 1000; index++)
    facts.push(["n", "noise", `${index}`]);
  const names = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"];
  for (let index = 0; index < 20; index++) {
    if (index < 2) facts.push([`x${index}`, "link", `k${index}`]);
    for (const name of names) facts.push([`x${index}`, name, `v${index}`]);
  }
  const query = `:me :uses ?q . ?x ?q ?k .
    ${names.map((name) => `?x :${name} ?${name}`).join(" . ")}`;
  // One row for the link, then the two that use it in all other patterns.
  assert.equal(await rowsBuilt(facts, query), 17);
});

test("a large join takes an unconnected pattern with one match early", async () => {
  const facts = [
    ["me", "start", "a"],
    ["me", "likes", "c5"],
  ];
  for (let index = 0; index < 50; index++) {
    facts.push(["a", "has", `b${index}`], [`b${index}`, "is", `c${index}`]);
  }
  const more = ["d", "e", "f", "g", "h"];
  for (const name of more) facts.push(["a", name, name]);
  const query = `:me :start ?a . ?a :has ?b . ?b :is ?c . :me :likes ?c .
    ${more.map((name) => `?a :${name} ?${name}`).join(" . ")}`;
  assert.equal(await rowsBuilt(facts, query), 9);
});

test("a custom estimator may choose among all patterns", async () => {
  const store = new MemoryStore();
  for (const [subject, predicate, object] of project) {
    store.addQuad(quad(iri(subject!), iri(predicate!), iri(object!)));
  }
  let asked = 0;
  const estimator = {
    estimatorKind: "custom",
    estimateJoinCost: () => asked++,
  };
  const engine = new WazooSparqlEngine({ store, estimator });
  await engine.execute({
    query: `PREFIX : <urn:> SELECT * { ${projectQuery} }`,
  });
  assert.equal(asked, 66); // 11 patterns, then 10, and so on.
});
