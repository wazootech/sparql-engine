import type { DatasetName } from "./scorecard-data.ts";
import { DENSE, STEPS } from "./scorecard-chains.ts";
import { LEADS, PROJECT, star } from "./scorecard-large-joins.ts";

/** ScorecardCase is one query on one world. */
export interface ScorecardCase {
  name: string;
  data: DatasetName;
  query: string;
}

const CITY = "?a :city ?c . ?b :city ?c . ?a :knows ?b";
const SAME_TYPE = ":p0 :type ?t . ?x :type ?t";
const TEAM = "?x :s1 :a1 . ?x :e ?a";
const PROJECT_11 = `${PROJECT} . ?a2 :tag :t2 . ?a2 :on2 ?z`;

/** patterns holds the bodies of SELECT * queries, by world. */
const patterns: Partial<Record<DatasetName, Record<string, string>>> = {
  cities: {
    "friends in one city": CITY,
    "friends of friends in one city": `${CITY} . ?d :city ?c . ?b :knows ?d`,
  },
  hub: {
    "friends in one city, half in one city": CITY,
    "friends of friends, half in one city": `${CITY} . ?d :city ?c . ?b :knows ?d`,
  },
  organisation: {
    "members who know each other":
      "?x :member ?a . ?x :member ?b . ?a :knows ?b",
  },
  oneType: {
    "everyone of one type": SAME_TYPE,
    "everyone of one type, with names": `${SAME_TYPE} . ?x :name ?n`,
  },
  fewOfType: {
    "one name": ":p7 :name ?n",
    "a few of a type, with names": `${SAME_TYPE} . ?x :name ?n`,
    "a few of a type, in one team": `${SAME_TYPE} . ?x :team :t3`,
  },
  page999: { "a team of 999": "?x :team :t3 . ?x :name ?n" },
  page1001: {
    "a team of 1001": "?x :team :t3 . ?x :name ?n",
    "OPTIONAL in 1001": "?x :team :t3 OPTIONAL { ?x :name ?n }",
  },
  graphs: {
    "short and long in a graph": "GRAPH :g { ?s :r ?o ; :p ?z }",
    "short and long in any graph": "GRAPH ?g { ?s :r ?o ; :p ?z }",
    "nothing to match in a graph": "GRAPH :g {}",
  },
  queue: {
    "four in a row of one type":
      ":h :is ?t . ?a :type ?t . ?b :type ?t . ?c :type ?t . ?d :type ?t . ?a :next ?b . ?b :next ?c . ?c :next ?d",
  },
  scattered: {
    "chain of 10":
      "?b :p3 ?a . ?c :p1 ?b . ?c :p3 :n0 . ?d :p5 ?e . ?e :p2 ?f . ?f :p1 ?g . ?h :p2 :n2 . ?h :p4 ?i . ?i :p0 ?j . :n0 :p5 ?j",
  },
  crowded: {
    "tree of 9, a few busy things":
      "?a :p4 ?b . ?c :p1 ?a . ?c :p0 ?d . ?e :p4 ?b . ?f :p2 ?b . ?g :p0 ?a . ?h :p0 ?d . :n1 :p5 ?b . :n0 :p5 ?g",
  },
  project20: { "large project, 11 patterns": PROJECT_11 },
  project20only: { "only one project, 11 patterns": PROJECT_11 },
  project300: { "large project, 9 patterns": PROJECT },
  wide: {
    "star of 12, one value each": star(12),
    "star of 12 from one": `:g :has ?x . ${star(12)}`,
    "star of 12 and nothing": `${star(12)} . ?x :none ?z`,
  },
  leads: { "leads in 8 regions with one hub": LEADS },
  steps: { "ten steps of one thing": STEPS },
  dense: { "dense chain of 8": DENSE },
  lists: {
    "OPTIONAL after a list": "?i :in :short OPTIONAL { ?i :name ?n }",
    "OPTIONAL after a list of 2000": "?i :in :long OPTIONAL { ?i :name ?n }",
    "OPTIONAL after half": "?i :in :half OPTIONAL { ?i :name ?n }",
    "OPTIONAL after everything": "?i :name ?n OPTIONAL { ?i :name ?m }",
    "OPTIONAL in OPTIONAL":
      "?i :in :short OPTIONAL { ?i :part ?p OPTIONAL { ?p :name ?n } }",
    "UNION after a list":
      "?i :in :short { ?i :name ?n } UNION { ?i :old ?n } UNION { ?i :part ?n }",
    "a group after a list": "?i :in :short { ?i :name ?n }",
  },
  network: {
    "chain of 3 from one": ":n1 :start ?a . ?a :e ?b . ?b :f ?c",
    "chain of 6 from one":
      ":n1 :start ?a . ?a :e ?b . ?b :f ?c . ?c :e ?d . ?d :f ?g . ?g :v ?h",
    // More than 8 patterns, so the planner takes them one at a time.
    "tree of 9 from one":
      "?c :e ?d . ?g :f ?i . ?c :e ?f . ?a :e ?b . ?b :e ?c . ?x :e ?c . ?b :e ?g . ?b :f ?h . :n1 :start ?a",
    "chain of 4, all long": "?a :e ?b . ?b :f ?c . ?c :e ?d . ?d :v ?h",
    "chain, short end last": "?a :e ?b . ?b :f ?c . ?c :s1 :a1",
    "star with one short": `${TEAM} . ?x :f ?b . ?x :v ?c . ?x :likes ?d`,
    "star of short ones": "?x :s1 ?a . ?x :s2 ?b . ?x :s3 ?c . ?x :e ?d",
    "star, all long": "?x :e ?a . ?x :f ?b . ?x :v ?c",
    "self-join": "?x :e ?y . ?y :e ?z",
    "cycle of 3": "?a :e ?b . ?b :f ?c . ?c :e ?a",
    "cycle of 4, one short":
      "?a :s1 ?z . ?a :e ?b . ?b :f ?c . ?c :e ?d . ?d :f ?a",
    "hub objects": "?h :is :hot . ?x :likes ?h . ?x :e ?y",
    "two starts": ":n1 :start ?a . :n9 :start ?b . ?a :e ?p . ?b :e ?q",
    "any predicate": "?x :start ?a . ?a ?p ?o",
    "one variable twice": "?x :s1 ?a . ?x :e ?x",
    "OPTIONAL after one": ":n1 :start ?x OPTIONAL { ?x :e ?a . ?a :v ?b }",
    "OPTIONAL after some": `${TEAM} OPTIONAL { ?a :f ?b . ?b :v ?c }`,
    EXISTS: `${TEAM} FILTER EXISTS { ?a :f ?b . ?b :v ?c }`,
    "EXISTS on a fixed subject": `${TEAM} FILTER EXISTS { :n7 :e ?b }`,
    "NOT EXISTS": `${TEAM} FILTER NOT EXISTS { ?a :s3 ?b }`,
    MINUS: `${TEAM} MINUS { ?x :s3 ?b . ?x :f ?y }`,
    UNION: `{ ${TEAM} } UNION { ?x :s2 :a1 . ?x :f ?a }`,
    VALUES: "VALUES ?x { :n1 :n2 :n3 } ?x :e ?a . ?a :v ?b",
    "VALUES with UNDEF":
      "VALUES (?x ?a) { (:n1 UNDEF) (UNDEF :n3) } ?x :e ?a . ?a :v ?b",
    subquery: "{ SELECT ?x { ?x :s1 :a1 } } ?x :e ?a . ?a :f ?b",
    "path beside a join": "?x :s1 :a1 . ?x :e/:f ?b . ?x :v ?v",
    "path from one": ":n1 :start/:e+ ?b",
    "path to a known end": "?x :s1 :a1 . ?y :e+ ?x",
    "path from a known start": "VALUES ?x { :n1 } ?x (:e|^:e) ?y",
  },
};

/** forms are queries that are more than a pattern. */
const forms: Record<string, string> = {
  "LIMIT 10, all long": "SELECT * { ?x :e ?a . ?a :v ?b } LIMIT 10",
  "LIMIT 10, one short": "SELECT * { ?x :s1 :a1 . ?x :v ?b } LIMIT 10",
  "ORDER BY and LIMIT":
    "SELECT * { ?x :s1 :a1 . ?x :v ?b } ORDER BY ?b ?x LIMIT 10",
  "count per group":
    "SELECT ?l (COUNT(*) AS ?n) { ?x :likes ?l . ?x :v ?v } GROUP BY ?l",
  ASK: `ASK { ${TEAM} . ?a :f ?b }`,
};

/** cases lists every query of the scorecard, world by world. */
export const cases: ScorecardCase[] = [
  ...Object.entries(patterns).flatMap(([data, bodies]) =>
    Object.entries(bodies).map(([name, body]) => ({
      name,
      data: data as DatasetName,
      query: `SELECT * { ${body} }`,
    })),
  ),
  ...Object.entries(forms).map(([name, query]) => ({
    name,
    data: "network" as const,
    query,
  })),
];
