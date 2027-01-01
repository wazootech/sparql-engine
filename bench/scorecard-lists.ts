import { each, type Fact } from "./scorecard-facts.ts";

/**
 * lists has 20,000 things with a name. The last ones are in lists of 100 and of
 * 2,000, and half of all are in the list `half`. Things of the short list also have
 * an old name, or a part with a name.
 */
export function lists(): Fact[] {
  const count = 20_000;
  return each(count, (index): Fact[] => {
    const place = count - index;
    const thing = `i${index}`;
    const facts: Fact[] = [[thing, "name", `"N${index}`]];
    if (index % 2) facts.push([thing, "in", "half"]);
    if (place <= 2000) facts.push([thing, "in", "long"]);
    if (place <= 100) {
      facts.push([thing, "in", "short"]);
      facts.push(
        place % 2 ? [thing, "old", `"O${index}`] : [thing, "part", `i${place}`],
      );
    }
    return facts;
  });
}

/** LISTS holds the patterns that follow a list with OPTIONAL, UNION or a group. */
export const LISTS: Record<string, string> = {
  "OPTIONAL after a list": "?i :in :short OPTIONAL { ?i :name ?n }",
  "OPTIONAL after a list of 2000": "?i :in :long OPTIONAL { ?i :name ?n }",
  "OPTIONAL after half": "?i :in :half OPTIONAL { ?i :name ?n }",
  "OPTIONAL after everything": "?i :name ?n OPTIONAL { ?i :name ?m }",
  "OPTIONAL in OPTIONAL":
    "?i :in :short OPTIONAL { ?i :part ?p OPTIONAL { ?p :name ?n } }",
  "UNION after a list":
    "?i :in :short { ?i :name ?n } UNION { ?i :old ?n } UNION { ?i :part ?n }",
  "a group after a list": "?i :in :short { ?i :name ?n }",
};

/** PAGE_1001 holds the patterns on just more facts than a request returns. */
export const PAGE_1001: Record<string, string> = {
  "a team of 1001": "?x :team :t3 . ?x :name ?n",
  "OPTIONAL in 1001": "?x :team :t3 OPTIONAL { ?x :name ?n }",
};
