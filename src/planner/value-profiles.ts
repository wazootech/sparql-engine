import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ValueCounts } from "@/planner/join-relation.ts";

/**
 * ValueProfiles groups the values of one variable by how often they occur in each
 * pattern. Values that occur equally often everywhere give equally many rows, so a
 * join of any patterns needs one look at each group, not at each value.
 */
export class ValueProfiles {
  /** Each profile has a number for each pattern, then one for the rows so far. */
  private readonly profiles: number[][] = [];
  private readonly values: number[] = [];
  private readonly known = new Map<string, number>();

  constructor(
    private readonly sides: ValueCounts[],
    rows: ValueCounts | undefined,
    private readonly limits?: ExecutionLimits,
  ) {
    const seen = new Set<string>();
    const groups = new Map<string, number>();
    // Only the values of the rows matter, unless a row joins with every value.
    const sources = rows && !rows.partial ? [rows] : sides;
    for (const source of sources) {
      limits?.countWork(source.distinct * sides.length);
      for (const key of source.keys()) {
        if (sources.length > 1) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        const profile = sides.map((side) => side.count(key));
        profile.push(rows?.count(key) ?? 1);
        const text = profile.join();
        const group = groups.get(text);
        if (group === undefined) {
          groups.set(text, this.profiles.length);
          this.profiles.push(profile);
          this.values.push(1);
        } else {
          this.values[group]!++;
        }
      }
    }
  }

  /** growth is how many rows each row gets from one more side, on average. */
  growth(joined: number[], next: number): number {
    const before = this.rows(joined);
    const mean = this.sides[next]!.mean;
    return before === 0 ? 0 : (this.rows([...joined, next]) / before) * mean;
  }

  /** rows counts the rows of a join, each side divided by its mean count. */
  private rows(joined: number[]): number {
    const key = joined.sort((left, right) => left - right).join();
    let total = this.known.get(key);
    if (total !== undefined) return total;
    total = 0;
    this.limits?.countWork(this.profiles.length * joined.length);
    for (let index = 0; index < this.profiles.length; index++) {
      const profile = this.profiles[index]!;
      let product = this.values[index]! * profile[this.sides.length]!;
      // Without the division, a hundred sides pass the largest number.
      for (const side of joined) {
        product *= profile[side]! / this.sides[side]!.mean;
      }
      total += product;
    }
    this.known.set(key, total);
    return total;
  }
}
