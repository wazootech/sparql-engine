import { each, type Fact } from "./scorecard-facts.ts";

/**
 * Spread says how a predicate picks its subjects and objects. A skew of 1 is even,
 * and a higher one picks a few things most of the time, as in real data.
 */
type Spread = [seed: number, subjectSkew: number, objectSkew: number];

/** COUNTS is how many facts scattered makes of p0, p1 and so on. */
const COUNTS = [4000, 4000, 4000, 80, 990, 990];

/**
 * scattered links 300 things by six predicates. The numbers look random, but the
 * same seeds always give the same ones.
 */
export function scattered(spreads: Spread[]): Fact[] {
  return spreads.flatMap(([seed, subjectSkew, objectSkew], index) => {
    let state = seed;
    const pick = (skew: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return `n${Math.floor(300 * (state / 2_147_483_647) ** skew)}`;
    };
    return each(COUNTS[index]!, (): Fact[] => [
      [pick(subjectSkew), `p${index}`, pick(objectSkew)],
    ]);
  });
}

/**
 * project gives one project `size` tasks, and each of the `others` one task. Things
 * a<kind>_<n> are linked to files of the large project: to each of them, or to the
 * given share.
 */
export function project(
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

/** PROJECT asks for files of my project that want the state of their own task. */
export const PROJECT =
  ":me :works ?p . ?p :task ?y . ?y :file ?z . ?y :state ?s . ?z :wants ?s . ?a0 :tag :t0 . ?a0 :on0 ?z . ?a1 :tag :t1 . ?a1 :on1 ?z";

/** star asks for `size` properties of the same thing. */
export const star = (size: number) =>
  Array.from({ length: size }, (_, index) => `?x :p${index} ?v${index}`).join(
    " . ",
  );

/** wide gives 3,000 things twelve properties each, and names one of them. */
export function wide(): Fact[] {
  return [
    ["g", "has", "x3"],
    ...each(3000, (index) =>
      each(12, (name): Fact[] => [
        [`x${index}`, `p${name}`, `v${name}_${index}`],
      ]),
    ),
  ];
}

/** REGIONS is how many regions share the hub of `leads`. */
const REGIONS = 8;

/**
 * leads has 20,000 people, 18,000 of them in one city, and 900 of them lead others.
 * Every region has that city and one of its own.
 */
export function leads(): Fact[] {
  const count = 20_000;
  const crowd = 18_000;
  return [
    ...each(count, (index) => [
      [`u${index}`, "city", index < crowd ? "hub" : `c${index}`],
    ]),
    ...each(900, (index) => [
      [`u${index}`, "lead", `u${(index * 7 + 1) % 900}`],
    ]),
    ...each(REGIONS, (index) => [
      [`s${index}`, "in", "hub"],
      [`s${index}`, "in", `c${crowd + 100 + index}`],
    ]),
  ];
}

/** LEADS asks for a row of leads, each in a city of the next region. */
export const LEADS = Array.from(
  { length: REGIONS },
  (_, index) =>
    `:s${index} :in ?c${index} . ?p${index} :city ?c${index} . ?p${index} :lead ?p${index + 1}`,
).join(" . ");

/** steps has ten kinds of steps of 1,100 things, just more than a request returns. */
export function steps(): Fact[] {
  return each(1100, (thing) =>
    each(10, (step): Fact[] => [
      [`t${step}_${thing}`, `step${step}`, `t${step + 1}_${thing}`],
    ]),
  );
}

/** STEPS follows all ten steps of one thing. */
export const STEPS = Array.from(
  { length: 10 },
  (_, step) =>
    `${step === 0 ? ":t0_1" : `?t${step}`} :step${step} ?t${step + 1}`,
).join(" . ");
