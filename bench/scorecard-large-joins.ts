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
