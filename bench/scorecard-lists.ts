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
