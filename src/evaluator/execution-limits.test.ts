import { aggregateValue, groupSolutions } from "@/evaluator/aggregate.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { filterBindingsArray } from "@/evaluator/binding-arrays.ts";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { WORK_PER_CHECK } from "@/evaluator/request-budget.ts";
import { ExpressionEvaluator } from "@/evaluator/expression-evaluator.ts";
import {
  innerJoin,
  joinPathPattern,
  leftJoin,
  minus,
} from "@/evaluator/join.ts";
import { joinTriplePattern, scanPathEntrySync } from "@/evaluator/join.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { pathSteps } from "@/evaluator/path-steps.ts";
import { scanEntries } from "@/evaluator/scan-entries.ts";
import { orderBindings } from "@/evaluator/select-order.ts";
import { applySelectPipeline } from "@/evaluator/select-pipeline.ts";
import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  BgpPattern,
  PropertyPath,
  SelectQuery,
  Triple,
} from "@/parser/ast.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rejected, thrown } from "../../test/thrown.ts";

const { literal, namedNode, quad, variable } = DataFactory;

const p = namedNode("urn:p");
const o = variable("o");

/** pastDeadline gives limits whose time is up: the next check throws. */
const pastDeadline = () => new ExecutionLimits({ timeoutMs: 0 });

/** many is enough work for one look at the clock. */
const many = Array.from({ length: WORK_PER_CHECK }, (_, i) =>
  literal(String(i)),
);

/** bindAll gives one solution per term, all under the same name. */
const bindAll = (name: string, terms: RdfTerm[] = many): TermBinding[] =>
  terms.map((term) => ({ [name]: term }));

const quads = many.map((term) => quad(namedNode("urn:s"), p, term));

/** select parses a SELECT query. */
const select = (query: string) =>
  new SparqlParser().parse(`PREFIX : <urn:> ${query}`) as SelectQuery;

/** triplesOf parses a group of triple patterns. */
const triplesOf = (group: string): Triple[] => {
  const [block] = select(`SELECT * { ${group} }`).where ?? [];
  return (block as BgpPattern).triples;
};

/** tripleOf parses the first triple pattern of a group. */
const tripleOf = (group: string) => triplesOf(group)[0];

const entry: ScanEntry = {
  subject: variable("s"),
  predicate: p,
  object: o,
  candidates: quads,
};

/** OPERATORS are the loops that can run long, with a lot of work for each. */
const OPERATORS: [name: string, run: (limits: ExecutionLimits) => unknown][] = [
  [
    "a triple pattern",
    (limits) => joinTriplePattern([{}], entry, null, null, limits),
  ],
  [
    "a triple pattern that binds nothing",
    (limits) =>
      joinTriplePattern([{}], { ...entry, subject: o }, null, null, limits),
  ],
  [
    "a triple-term pattern",
    (limits) =>
      joinTriplePattern(
        [{}],
        { ...entry, tripleTermObject: true },
        null,
        null,
        limits,
      ),
  ],
  [
    "a path's pairs",
    (limits) =>
      joinPathPattern(
        [{}],
        {
          subject: variable("s"),
          object: literal("none"),
          pairs: quads,
        },
        limits,
      ),
  ],
  [
    "a path inside EXISTS",
    (limits) =>
      scanPathEntrySync(
        quads,
        tripleOf("?s :p+ ?o").predicate as PropertyPath,
        namedNode("urn:s"),
        o,
        limits,
      ),
  ],
  [
    "a join",
    (limits) => [
      ...innerJoin(bindAll("o"), bindAll("x", many.slice(0, 2)), limits),
    ],
  ],
  [
    "a hash join",
    (limits) => [...innerJoin(bindAll("o"), bindAll("o"), limits)],
  ],
  [
    "OPTIONAL",
    (limits) => [...leftJoin(bindAll("o"), bindAll("o"), () => false, limits)],
  ],
  [
    "OPTIONAL with nothing shared",
    (limits) => [
      ...leftJoin(
        bindAll("o"),
        bindAll("x", many.slice(0, 2)),
        () => false,
        limits,
      ),
    ],
  ],
  ["MINUS", (limits) => [...minus(bindAll("o"), bindAll("o"), limits)]],
  [
    "FILTER",
    (limits) => filterBindingsArray(bindAll("o"), () => false, limits),
  ],
  [
    "VALUES",
    (limits) => joinValues(bindAll("o"), [{ "?o": literal("none") }], limits),
  ],
  [
    "GROUP BY",
    (limits) =>
      groupSolutions(
        bindAll("o"),
        [{ expression: o }],
        (_, binding) => binding.o,
        limits,
      ),
  ],
  [
    "an aggregate",
    (limits) =>
      aggregateValue(
        {
          type: "aggregate",
          aggregation: "count",
          expression: o,
          distinct: false,
        },
        bindAll("o"),
        (_, binding) => binding.o,
        limits,
      ),
  ],
  [
    "ORDER BY",
    (limits) =>
      orderBindings(
        bindAll("o").map((binding) => ({ binding, group: null })),
        [{ expression: o }],
        new ExpressionEvaluator(),
        { limits },
      ),
  ],
  [
    "projection",
    (limits) =>
      applySelectPipeline(
        bindAll("o"),
        select("SELECT (?o AS ?x) {}"),
        new ExpressionEvaluator(),
        { limits },
      ),
  ],
];

for (const [name, run] of OPERATORS) {
  test(`ExecutionLimits - ${name} looks at the clock while it works`, () => {
    run(new ExecutionLimits());
    const error = thrown(() => run(pastDeadline()), SparqlLimitError);
    assert.equal(error.kind, "time");
  });
}

test("ExecutionLimits - a path over a store looks at the clock", async () => {
  const error = await rejected(
    () =>
      pathSteps(
        { store: new MemoryStore(quads), limits: pastDeadline() },
        tripleOf("?s :p+ ?o").predicate,
        "forward",
        namedNode("urn:s"),
      ),
    SparqlLimitError,
  );
  assert.equal(error.kind, "time");
});

test("ExecutionLimits - trailing VALUES skips the groups it can't join", () => {
  // 1000 groups of 4 solutions; HAVING and the keys are the costly part.
  const bindings = Array.from({ length: 4000 }, (_, i) => ({
    s: namedNode(`urn:s${i % 1000}`),
    o: literal(String(i)),
  }));
  const workOf = (values: string) => {
    let work = 0;
    const limits = new ExecutionLimits({ maxRows: 1_000_000 });
    const countWork = limits.countWork.bind(limits);
    limits.countWork = (units) => {
      work += units;
      countWork(units);
    };
    const query = `SELECT ?s {} GROUP BY ?s HAVING (COUNT(DISTINCT ?o) > 1) ${values}`;
    const rows = applySelectPipeline(
      bindings,
      select(query),
      new ExpressionEvaluator(),
      { limits },
    );
    return { work, rows: rows.length };
  };
  const all = workOf("");
  const two = workOf("VALUES ?s { :s1 :s2 }");
  assert.deepEqual([all.rows, two.rows], [1000, 2]);
  assert.ok(two.work < all.work / 5, `${two.work} of ${all.work}`);
  const none = workOf("VALUES ?s { }");
  assert.deepEqual([none.rows, none.work], [0, 0]);
});

test("ExecutionLimits - work below one check never reads the clock", () => {
  const limits = pastDeadline();
  limits.countWork(WORK_PER_CHECK - 1);
  thrown(() => limits.countWork(1), SparqlLimitError);
});

test("ExecutionLimits - the default timeout is checked but not set", () => {
  const limits = new ExecutionLimits({ defaultTimeoutMs: 0 });
  assert.equal(limits.isSet, false);
  const error = thrown(
    () => limits.countWork(WORK_PER_CHECK),
    SparqlLimitError,
  );
  assert.deepEqual([error.kind, error.limit], ["time", 0]);
  const chosen = new ExecutionLimits({
    timeoutMs: 60_000,
    defaultTimeoutMs: 0,
  });
  assert.equal(chosen.isSet, true);
  chosen.countWork(WORK_PER_CHECK);
});

test("ExecutionLimits - keeps throwing once the rows are used up", () => {
  const limits = new ExecutionLimits({ maxRows: 2 });
  limits.countRows(2);
  limits.check();
  thrown(() => limits.countRow({}), SparqlLimitError);
  thrown(() => limits.check(), SparqlLimitError);
});

test("ExecutionLimits - maxRows sets how much work a request may do", () => {
  for (const maxRows of [0, 1000]) {
    const limits = new ExecutionLimits({ maxRows });
    const work = 1_000_000 + 1000 * maxRows;
    limits.countWork(work);
    const error = thrown(
      () => limits.countWork(WORK_PER_CHECK),
      SparqlLimitError,
    );
    assert.equal(error.kind, "rows");
  }
});

test("ExecutionLimits - a key that was there already takes no room", () => {
  const limits = new ExecutionLimits({ maxRows: 0 });
  const keys = new CountedKeys(limits);
  assert.equal(
    keys.add(100_000, () => "a"),
    true,
  );
  for (let i = 0; i < 20; i++) {
    assert.equal(
      keys.add(100_000, () => "a"),
      false,
    );
  }
  thrown(() => {
    for (let i = 0; i < 20; i++) {
      keys.add(100_000, () => `b${i}`);
    }
  }, SparqlLimitError);
});

test("ExecutionLimits - no limit means no error", () => {
  for (const options of [{}, { maxRows: Infinity, timeoutMs: Infinity }]) {
    const limits = new ExecutionLimits(options);
    limits.countRows(2_000_000);
    limits.countBytes(1e9);
    limits.countText(1e9);
    limits.check();
  }
});

test("scanEntries - patterns with the same constants share one scan", async () => {
  const store = new MemoryStore(quads.slice(0, 3));
  const scans: (string | undefined)[] = [];
  const counted = {
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      scans.push(terms[1]?.value);
      return store.match(...terms);
    },
  } as unknown as RdfStore;
  const group = "?a ?b ?c . ?d ?e ?f . ?g :p ?h . ?i :p ?j . ?k :q ?l";
  const entries = await scanEntries(counted, triplesOf(group));
  assert.deepEqual(scans, [undefined, "urn:p", "urn:q"]);
  assert.deepEqual(
    entries.map(({ subject, candidates }) => [
      subject.value,
      candidates.length,
    ]),
    [
      ["a", 3],
      ["d", 3],
      ["g", 3],
      ["i", 3],
      ["k", 0],
    ],
  );
});
