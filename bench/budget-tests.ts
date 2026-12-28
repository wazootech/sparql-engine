// The queries of bench/budget.ts, with the time that each may take.
import { DataFactory } from "@/term/public.ts";
import { MemoryStore as Store } from "@/store/memory-store.ts";

const { namedNode, literal, quad } = DataFactory;

/** BudgetTest is a query with its budget. */
export interface BudgetTest {
  name: string;
  query: string;
  /**
   * Per-test ceiling in ms/iter on the GitHub Actions runner — the
   * environment this gate actually runs in. Calibrate only from the MEDIAN
   * of recent main-branch CI runs, at ~2.5-3x the median with headroom over
   * the slowest observed run: the original chain ceiling came from one
   * lucky-fast run, and a noise-slowed runner later red-gated at-parity
   * code with it (PR #203 — the median gate below is the other half of the
   * fix). Never calibrate locally; dev machines run ~3x faster than CI.
   * A genuine ~3x regression still trips every row, and catastrophic ones
   * (EXISTS per-probe re-indexing once hit ~480x) at any budget. Current
   * ceilings derive from 14 Aug-2026 main runs (row medians 0.9-1.4 ms,
   * observed maxima up to 2.8); fresher distributions accumulate in the
   * job-summary JSON blocks this script appends on CI (see
   * writeStepSummary below).
   */
  budgetMs: number;
  /** people runs the query on this many people instead, of three triples each. */
  people?: number;
}

/** tests are the queries that the budget check runs. */
export const tests: BudgetTest[] = [
  {
    name: "BGP 2-pattern join",
    query:
      "SELECT ?s ?name WHERE { ?s <http://xmlns.com/foaf/0.1/name> ?name . ?s <http://example.org/p> ?o }",
    budgetMs: 3.5,
  },
  {
    name: "Reorder chain join",
    query:
      "SELECT ?s WHERE { ?s <http://example.org/p1> ?o1 . ?o1 <http://example.org/p2> ?o2 }",
    budgetMs: 2.5,
  },
  {
    name: "EXISTS filter",
    query:
      "SELECT ?s WHERE { ?s <http://xmlns.com/foaf/0.1/name> ?n " +
      "FILTER EXISTS { ?s <http://example.org/p> ?o } }",
    budgetMs: 3.0,
  },
  {
    name: "Nested EXISTS filter",
    query:
      "SELECT ?s WHERE { ?s <http://xmlns.com/foaf/0.1/name> ?n " +
      "FILTER EXISTS { ?s <http://example.org/p1> ?o . " +
      "FILTER EXISTS { ?o <http://example.org/p2> ?x } } }",
    budgetMs: 4.0,
  },
  // One person's neighbor: a scan of all names takes 39 ms on a fast laptop at
  // 120,000 triples, and a lookup 0.1 ms (issue #411).
  ...[400, 40_000].map((people) => ({
    name: `Selective join, ${people * 3} triples`,
    query:
      "SELECT ?n { <http://example.org/s7> <http://example.org/knows> ?b . " +
      "?b <http://example.org/name> ?n }",
    budgetMs: 5.0,
    people,
  })),
];

/** peopleStore holds people with a name and an age, who each know another. */
export function peopleStore(people: number): Store {
  const store = new Store();
  const person = (index: number) =>
    namedNode(`http://example.org/s${index % people}`);
  for (let index = 0; index < people; index++) {
    const facts = {
      name: literal(`Name ${index}`),
      age: literal(`${index % 90}`),
      knows: person(index * 7),
    };
    for (const [name, object] of Object.entries(facts)) {
      const predicate = namedNode(`http://example.org/${name}`);
      store.addQuad(quad(person(index), predicate, object));
    }
  }
  return store;
}
