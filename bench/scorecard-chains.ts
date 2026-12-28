import { each, type Fact } from "./scorecard-facts.ts";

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

/**
 * dense has eight kinds of 10,000 links. Of each kind, 50 things link to all 50 of
 * the next, so the lookups find much and rule out nothing.
 */
export function dense(): Fact[] {
  return [
    ...each(50, (thing): Fact[] => [["g", "has", `l0_${thing}`]]),
    ...each(8, (kind) => [
      ...each(10_000 - 2500, (index): Fact[] => [
        [`o${kind}_${index}`, `link${kind}`, `o${kind + 1}_${index}`],
      ]),
      ...each(50, (from) =>
        each(50, (to): Fact[] => [
          [`l${kind}_${from}`, `link${kind}`, `l${kind + 1}_${to}`],
        ]),
      ),
    ]),
    ...each(10_000, (index): Fact[] => [[`e${index}`, "end", `f${index}`]]),
  ];
}

/** DENSE follows all links to something that has an end. There is none. */
export const DENSE = `:g :has ?l0 . ${Array.from(
  { length: 8 },
  (_, kind) => `?l${kind} :link${kind} ?l${kind + 1}`,
).join(" . ")} . ?l8 :end ?z`;

/** QUEUE asks for four people of one type in a row. */
export const QUEUE =
  ":h :is ?t . ?a :type ?t . ?b :type ?t . ?c :type ?t . ?d :type ?t . ?a :next ?b . ?b :next ?c . ?c :next ?d";
