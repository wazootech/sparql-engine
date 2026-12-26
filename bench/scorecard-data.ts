import { DataFactory } from "@/term/public.ts";
import { MemoryStore } from "@/store/memory-store.ts";

const { namedNode, literal, quad } = DataFactory;

/** Fact is a subject, predicate and object, and the graph if it is named. */
type Fact = [string, string, string, string?];

/** each calls build for 0 up to count and joins the facts it returns. */
function each(count: number, build: (index: number) => Fact[]): Fact[] {
  return Array.from({ length: count }, (_, index) => build(index)).flat();
}

/** friends gives everyone a city, and `degree` people they know. */
function friends(
  count: number,
  degree: number,
  city: (index: number) => string,
): Fact[] {
  return each(count, (index) => [
    [`u${index}`, "city", city(index)],
    ...each(degree, (step) => [
      [`u${index}`, "knows", `u${(index * 7 + step * 13 + 1) % count}`],
    ]),
  ]);
}

/** typed gives everyone a name and a team, and a share of them the type C. */
function typed(count: number, share: number): Fact[] {
  return each(count, (index) => [
    [`p${index}`, "type", index < count * share ? "C" : `K${index % 7}`],
    [`p${index}`, "name", `"N${index}`],
    [`p${index}`, "team", `t${index % 50}`],
  ]);
}

/** network has long patterns (e, f, v, likes) and short ones (s1 to start). */
function network(): Fact[] {
  const size = 6000;
  return [
    ...each(size, (index): Fact[] => [
      [`n${index}`, "e", `n${(index * 7 + 1) % size}`],
      [`n${index}`, "f", `n${(index * 11 + 3) % size}`],
      [`n${index}`, "v", `"${index % 100}`],
      [`n${index}`, "likes", index % 3 ? `h${index % 2}` : `x${index}`],
    ]),
    ...each(300, (index): Fact[] => [
      [`n${index}`, "s1", `a${index % 3}`],
      [`n${index}`, "s2", `a${index % 5}`],
      [`n${index + 200}`, "s3", `b${index % 2}`],
    ]),
    ["n1", "start", "n2"],
    ["n9", "start", "n5"],
    ["h0", "is", "hot"],
    ["h1", "is", "hot"],
    ["x3", "is", "cold"],
  ];
}

/** graphs keeps all of its facts in one named graph. */
function graphs(): Fact[] {
  return each(2000, (index): Fact[] => [
    [`s${index}`, "p", `o${index}`, "g"],
    ...each(index < 50 ? 1 : 0, (): Fact[] => [[`s${index}`, "r", "x", "g"]]),
  ]);
}

/**
 * scattered has 300 things, with 4,000 facts of three predicates each and fewer of
 * three more. Some predicates are mostly about a few things, as in real data. The
 * numbers look random, but are the same each time.
 */
function scattered(): Fact[] {
  let state = 47_514;
  const pick = (skew: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return `n${Math.floor(300 * (state / 2_147_483_647) ** skew)}`;
  };
  const facts = (
    predicate: string,
    count: number,
    subjectSkew: number,
    objectSkew: number,
  ) =>
    each(count, (): Fact[] => [
      [pick(subjectSkew), predicate, pick(objectSkew)],
    ]);
  return [
    ...facts("p0", 4000, 1, 1),
    ...facts("p1", 4000, 3, 1),
    ...facts("p2", 4000, 1, 1),
    ...facts("p3", 80, 3, 3),
    ...facts("p4", 990, 1, 3),
    ...facts("p5", 990, 1, 8),
  ];
}

/**
 * project gives one project `size` tasks, and each of the `others` one task. Things
 * a<kind>_<n> are linked to files of the large project: to each of them, or to the
 * given share.
 */
function project(
  size: number,
  kinds: number,
  share: number,
  others: number,
): Fact[] {
  const task = (project: string, own: string, next: string): Fact[] => [
    [project, "task", `y${own}`],
    [`y${own}`, "file", `z${own}`],
    [`y${own}`, "state", `s${own}`],
    [`z${own}`, "wants", `s${next}`],
  ];
  let linked = 0;
  return [
    ["me", "works", "large"],
    ...each(size, (index) =>
      task("large", `${index}`, `${(index + 1) % size}`),
    ),
    ...each(others, (index) =>
      task(`p${index}`, `_${index}`, `_${(index + 1) % others}`),
    ),
    ...each(kinds, (kind) => [
      ...each(size - 1, (thing) => [
        [`a${kind}_${thing}`, "tag", `t${kind}`],
        ...each(size, (file): Fact[] => {
          linked += share;
          if (linked < 1) return [];
          linked -= 1;
          return [[`a${kind}_${thing}`, `on${kind}`, `z${file}`]];
        }),
      ]),
      ...each(others, (index): Fact[] => [
        [`b${kind}_${index}`, `on${kind}`, `z_${index}`],
      ]),
    ]),
  ];
}

/** datasets builds each world of the scorecard. None of them is random. */
export const datasets = {
  cities: () => friends(999, 4, (index) => `c${index % 5}`),
  hub: () => friends(990, 2, (index) => (index < 480 ? "hub" : `c${index}`)),
  organisation: () => [
    ...each(900, (index): Fact[] => [["org", "member", `u${index}`]]),
    ...friends(900, 10, (index) => `c${index % 5}`),
  ],
  oneType: () => typed(1300, 1),
  fewOfType: () => typed(10_000, 0.05),
  page999: () => typed(999, 1),
  page1001: () => typed(1001, 1),
  network,
  graphs,
  scattered,
  project20: () => project(20, 3, 1, 3000),
  project20only: () => project(20, 3, 1, 0),
  project300: () => project(300, 2, 0.3, 3000),
};

/** DatasetName names a world of the scorecard. */
export type DatasetName = keyof typeof datasets;

function term(value: string) {
  return value.startsWith('"')
    ? literal(value.slice(1))
    : namedNode(`urn:${value}`);
}

/** buildStore loads a world into a MemoryStore. */
export function buildStore(name: DatasetName): MemoryStore {
  const store = new MemoryStore();
  for (const [subject, predicate, object, graph] of datasets[name]()) {
    store.addQuad(
      quad(
        namedNode(`urn:${subject}`),
        namedNode(`urn:${predicate}`),
        term(object),
        graph === undefined ? undefined : namedNode(`urn:${graph}`),
      ),
    );
  }
  return store;
}
