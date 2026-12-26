import { each, type Fact } from "./scorecard-facts.ts";

/**
 * scattered has 300 things, with 4,000 facts of three predicates each and fewer of
 * three more. Some predicates are mostly about a few things, as in real data. The
 * numbers look random, but are the same each time.
 */
export function scattered(): Fact[] {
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
