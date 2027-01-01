import * as fc from "fast-check";
import type { Arbitrary } from "fast-check";

/**
 * Generators for the OPTIONAL differential test: small datasets with blank nodes
 * and named graphs, and queries that put OPTIONAL, UNION, groups, MINUS and GRAPH
 * after solutions with duplicates and unbound variables. No LIMIT: without a full
 * order its rows are a choice.
 */

/** OptionalCase is a dataset, as SPARQL INSERT DATA takes it, and a query. */
export interface OptionalCase {
  data: string;
  query: string;
}

const pick = (...values: string[]): Arbitrary<string> =>
  fc.constantFrom(...values);

const VARIABLES = ["?x", "?y", "?z", "?w"];
const dataNode = pick(":a", ":b", ":c", "_:m", "_:n");
const dataTriple = fc
  .tuple(dataNode, pick(":p", ":q", ":r"), fc.oneof(dataNode, pick("1", "2")))
  .map((terms) => terms.join(" "));
const triples = (minLength: number, maxLength: number) =>
  fc
    .array(dataTriple, { minLength, maxLength })
    .map((items) => items.map((item) => `${item} . `).join(""));
const data = fc
  .tuple(
    // With fewer triples, a pattern is hardly ever longer than the terms known.
    fc.oneof(triples(0, 9), triples(12, 30)),
    triples(0, 15),
    triples(0, 3),
  )
  // Each graph has a quad: engines differ on graphs without one (issue #402).
  .map(
    ([main, g, h]) =>
      `${main} GRAPH :g { :d :r :d . ${g} } GRAPH :h { :d :r :d . ${h} }`,
  );

/** The subject is most often ?x or ?y, which the left side most often binds. */
const subject = pick("?x", "?x", "?x", "?y", "?y", "?z", "?w", ":a");
const object = pick(...VARIABLES, "?y", "?z", ":b", "1");
const predicate = pick(":p", ":p", ":q", ":q", ":r", "?v");
const block = fc
  .array(fc.tuple(subject, predicate, object), { minLength: 1, maxLength: 2 })
  .map((items) => `${items.map((item) => item.join(" ")).join(" . ")} . `);

const condition = fc.oneof(
  fc
    .tuple(pick(...VARIABLES), pick("=", "!=", "<"), pick(...VARIABLES, ":a"))
    .map((terms) => terms.join(" ")),
  fc
    .tuple(pick("", "!"), pick(...VARIABLES))
    .map(([sign, name]) => `${sign}BOUND(${name})`),
);
const filter = fc.oneof(
  { arbitrary: condition.map((item) => `FILTER(${item})`), weight: 3 },
  { arbitrary: block.map((item) => `FILTER EXISTS { ${item}}`), weight: 1 },
);
const values = pick(
  "VALUES ?x { :a :b :a }",
  "VALUES ?x { :a UNDEF :z }",
  "VALUES ?x { 1 }",
  "VALUES (?x ?y) { (:a :b) (UNDEF :b) (:c UNDEF) }",
);

const { group } = fc.letrec<{ group: string; item: string }>((tie) => ({
  group: fc
    .tuple(
      fc.option(block, { nil: "", freq: 5 }),
      fc.array(tie("item"), { maxLength: 2 }),
      fc.option(filter, { nil: "", freq: 1 }),
    )
    .map(([first, items, last]) => `{ ${first}${items.join(" ")} ${last} }`),
  item: fc.oneof(
    { maxDepth: 3, withCrossShrink: true },
    values,
    tie("group").map((body) => `OPTIONAL ${body}`),
    tie("group").map((body) => `OPTIONAL ${body}`),
    fc
      .tuple(tie("group"), tie("group"))
      .map(([left, right]) => `${left} UNION ${right}`),
    tie("group"),
    tie("group").map((body) => `MINUS ${body}`),
    // Oxigraph and Comunica skip ?g when nothing inside needs a graph.
    fc
      .tuple(pick(":g", "?g"), block, tie("group"))
      .map(([name, first, body]) => `GRAPH ${name} { ${first}${body} }`),
    tie("group").map((body) => `{ SELECT ?x ?y ${body} }`),
  ),
}));

/** left gives solutions with duplicates, unbound variables or literals. */
const left = fc.oneof(
  { arbitrary: block, weight: 3 },
  { arbitrary: values, weight: 2 },
  {
    arbitrary: fc
      .tuple(block, block)
      .map(([first, second]) => `${first}OPTIONAL { ${second}}`),
    weight: 1,
  },
  {
    arbitrary: fc
      .tuple(block, block)
      .map(([first, second]) => `{ ${first}} UNION { ${second}}`),
    weight: 1,
  },
);
const joined = fc.oneof(
  { arbitrary: group.map((body) => `OPTIONAL ${body}`), weight: 3 },
  {
    arbitrary: fc
      .tuple(group, group)
      .map(([one, two]) => `${one} UNION ${two}`),
    weight: 1,
  },
  { arbitrary: group, weight: 1 },
);

/** optionalCase generates a dataset and a query. */
export const optionalCase: Arbitrary<OptionalCase> = fc.record({
  data,
  query: fc
    .tuple(left, fc.array(joined, { minLength: 1, maxLength: 2 }), fc.boolean())
    .map(([first, rest, inGraph]) => {
      const body = `${first} ${rest.join(" ")}`;
      return `SELECT * { ${inGraph ? `GRAPH :g { ${body} }` : body} }`;
    }),
});
