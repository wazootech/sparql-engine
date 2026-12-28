import { dense, steps } from "./scorecard-chains.ts";
import { DataFactory } from "@/term/public.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { each, type Fact } from "./scorecard-facts.ts";
import { lists } from "./scorecard-lists.ts";
import { leads, project, scattered, wide } from "./scorecard-large-joins.ts";

const { namedNode, literal, quad } = DataFactory;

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

/** queue has 5,000 people of one type, each before the next. */
function queue(): Fact[] {
  return [
    ["h", "is", "T"],
    ...each(5000, (index): Fact[] => [
      [`x${index}`, "type", "T"],
      [`x${index}`, "next", `x${index + 1}`],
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
  queue,
  scattered: () =>
    scattered([
      [47_514, 1, 1],
      [717_269_520, 3, 1],
      [1_958_184_806, 1, 1],
      [288_772_231, 3, 3],
      [2_051_653_526, 1, 3],
      [1_142_690_728, 1, 8],
    ]),
  crowded: () =>
    scattered([
      [352_618_016, 1, 1],
      [884_253_170, 3, 1],
      [650_367_584, 8, 1],
      [1_874_749_683, 3, 8],
      [709_807_334, 3, 1],
      [1_923_681_732, 1, 8],
    ]),
  wide,
  leads,
  steps,
  dense,
  lists,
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
