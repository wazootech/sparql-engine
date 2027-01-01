import * as fc from "fast-check";
import type { Arbitrary } from "fast-check";

/**
 * Generators for the EXISTS differential tests: small datasets over a few
 * terms, and queries with EXISTS in every clause, over paths, GRAPH, UNION,
 * OPTIONAL, MINUS, subqueries, triple terms and more EXISTS. No LIMIT: without
 * a full order its rows are a choice.
 */

/** ExistsCase is a dataset, as TriG, and queries to run on it. */
export interface ExistsCase {
  data: string;
  queries: string[];
}

const pick = (...values: string[]): Arbitrary<string> =>
  fc.constantFrom(...values);

/** `:z` is in no data, so paths of zero steps meet a term outside the graph. */
const node = pick("?x", "?y", "?z", "?w", ":a", ":b", ":z");
const object = pick("?x", "?y", "?z", "?w", ":a", ":b", ":z", "1");
const predicate = pick(":p", ":p", ":q", ":q", ":r", "?v");
const dataNode = pick(":a", ":b", ":c", ":d");
const dataTriple = fc
  .tuple(dataNode, pick(":p", ":q", ":r"), pick(":a", ":b", ":c", ":d", "1"))
  .map((terms) => terms.join(" "));
const dataStatement = fc.oneof(
  { arbitrary: dataTriple, weight: 6 },
  {
    arbitrary: fc
      .tuple(dataNode, dataTriple)
      .map(([subject, triple]) => `${subject} rdf:reifies <<( ${triple} )>>`),
    weight: 1,
  },
);

const data = fc
  .tuple(
    fc.array(dataStatement, { maxLength: 6 }),
    fc.array(dataStatement, { maxLength: 4 }),
    fc.array(dataStatement, { maxLength: 4 }),
    pick("named", "named", "named", "default only"),
  )
  .map(
    ([main, g, h, graphs]) =>
      `${main.map((item) => `${item} . `).join("")}` +
      (graphs === "named"
        ? `GRAPH :g { ${g.join(" . ")} } GRAPH :h { ${h.join(" . ")} }`
        : ""),
  );

const { path } = fc.letrec<{ path: string }>((tie) => ({
  path: fc.oneof(
    { maxDepth: 2, withCrossShrink: true },
    pick(":p", ":q", ":r"),
    pick("!:p", "!(:p|^:q)", "!^:q"),
    tie("path").map((item) => `^(${item})`),
    fc
      .tuple(tie("path"), pick("?", "*", "+"))
      .map(([item, sign]) => `(${item})${sign}`),
    fc
      .array(tie("path"), { minLength: 2, maxLength: 3 })
      .map((items) => `(${items.join("/")})`),
    fc
      .tuple(tie("path"), tie("path"))
      .map(([left, right]) => `(${left}|${right})`),
  ),
}));

const triple = fc.oneof(
  { arbitrary: fc.tuple(node, predicate, object), weight: 4 },
  { arbitrary: fc.tuple(node, path, object), weight: 3 },
  {
    arbitrary: fc
      .tuple(node, pick("rdf:reifies", "?v"), node, predicate, object)
      .map(([s, p, ...inner]) => [s, p, `<<( ${inner.join(" ")} )>>`]),
    weight: 1,
  },
);
const block = fc
  .array(triple, { minLength: 1, maxLength: 2 })
  .map((items) => `${items.map((item) => item.join(" ")).join(" . ")} . `);

/** alias numbers the variables that subqueries bind, which must be new ones. */
const alias = fc.nat({ max: 9999 });

const { group } = fc.letrec<{ group: string; item: string }>((tie) => ({
  group: fc
    .tuple(
      fc.option(block, { nil: "" }),
      fc.array(tie("item"), { maxLength: 2 }),
    )
    .map(([first, items]) => `{ ${first}${items.join(" ")} }`),
  item: fc.oneof(
    { maxDepth: 3, withCrossShrink: true },
    pick("VALUES ?x { :a :b :z }", "FILTER(BOUND(?x))"),
    fc
      .tuple(pick(":g", ":h", ":missing", "?g"), tie("group"))
      .map(([name, body]) => `GRAPH ${name} ${body}`),
    fc
      .tuple(tie("group"), tie("group"))
      .map(([left, right]) => `${left} UNION ${right}`),
    fc
      .tuple(pick("OPTIONAL", "MINUS", ""), tie("group"))
      .map(([word, body]) => `${word} ${body}`),
    fc
      .tuple(pick("EXISTS", "NOT EXISTS"), tie("group"))
      .map(([word, body]) => `FILTER ${word} ${body}`),
    fc
      .tuple(pick("*", "?x", "?y", "(COUNT(*) AS ?n"), alias, tie("group"))
      .map(([head, id, body]) =>
        head.startsWith("(")
          ? `{ SELECT ${head}${id}) ${body} }`
          : `{ SELECT ${head} ${body} }`,
      ),
    fc
      .tuple(tie("group"), tie("group"), alias)
      .map(
        ([body, tested, id]) =>
          `{ SELECT ?x (EXISTS ${tested} AS ?e${id}) ${body} GROUP BY ?x }`,
      ),
  ),
}));

/** Every query tests `?x`, and some of them `?o`, against the EXISTS group. */
const query = fc
  .tuple(
    fc.integer({ min: 0, max: 9 }),
    group,
    pick("EXISTS", "NOT EXISTS"),
    group,
  )
  .map(([form, body, word, other]) => {
    const test = `${word} ${body}`;
    return [
      `SELECT ?x ?o { ?x :p ?o FILTER ${test} }`,
      `SELECT ?x { ?x :p|:q ?o FILTER ${test} }`,
      `SELECT ?x ?g { GRAPH ?g { ?x :p ?o FILTER ${test} } }`,
      `SELECT ?x { GRAPH :g { { SELECT ?x { ?x :p ?o FILTER ${test} } } } }`,
      `SELECT ?x (${test} AS ?t) { ?x :p ?o }`,
      `SELECT ?x { ?x :p ?o } GROUP BY ?x HAVING (${test})`,
      `SELECT ?x ?s { ?x :p ?o OPTIONAL { ?s :q ?o FILTER ${test} } }`,
      `SELECT ?x ?t { ?x :p ?o BIND(${test} AS ?t) }`,
      `SELECT ?x ?t { GRAPH ?g { { SELECT ?x (${test} AS ?t) { ?x :q ?o } } } }`,
      `SELECT ?x (EXISTS ${other} AS ?t) { ?x :p ?o FILTER ${test} } ORDER BY (EXISTS ${other})`,
    ][form];
  });

/** existsCase generates a dataset and three queries. */
export const existsCase: Arbitrary<ExistsCase> = fc.record({
  data,
  queries: fc.array(query, { minLength: 3, maxLength: 3 }),
});
