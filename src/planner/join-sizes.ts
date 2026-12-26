import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import {
  type JoinRelation,
  rowsRelation,
  type ValueCounts,
} from "@/planner/join-relation.ts";
import { ValueProfiles } from "@/planner/value-profiles.ts";

/** SharedVariable has the profiles of a variable, and the patterns they cover. */
interface SharedVariable {
  profiles: ValueProfiles;
  patterns: number[];
}

/**
 * JoinSizes estimates how many rows a join gives, from how often each value
 * occurs in each pattern. For one shared variable that is exact, however uneven
 * the values are. For more variables it takes them as independent.
 *
 * An average, such as quads divided by distinct values, can't tell one large
 * city among many small ones from cities of equal size.
 */
export class JoinSizes {
  private rows: JoinRelation;
  private readonly left: Set<number>;
  private readonly rowCounts = new Map<string, ValueCounts>();
  private readonly shared = new Map<string, SharedVariable>();

  constructor(
    private readonly patterns: JoinRelation[],
    rows: TermBinding[],
    private readonly limits?: ExecutionLimits,
  ) {
    this.left = new Set(patterns.keys());
    this.rows = rowsRelation(rows);
  }

  /** joined replaces the rows by those after joining a pattern. */
  joined(pattern: number, rows: TermBinding[]): void {
    this.left.delete(pattern);
    // Neither the old rows nor the new ones are in what is known about these.
    for (const name of this.rows.variables) this.shared.delete(name);
    for (const name of this.patterns[pattern]!.variables) {
      this.shared.delete(name);
    }
    this.rows = rowsRelation(rows);
    this.rowCounts.clear();
  }

  /** rowCount is the number of rows so far. */
  get rowCount(): number {
    return this.rows.size;
  }

  /** hasOneEach tells whether no row can join with two quads of a pattern. */
  hasOneEach(pattern: number): boolean {
    const { size, variables } = this.patterns[pattern]!;
    if (size <= 1) return true;
    return [...variables].some((name) => {
      if (!this.rows.variables.has(name) || this.countsOfRows(name).partial) {
        return false;
      }
      return this.countsOf(pattern, name).distinct === size;
    });
  }

  /** isCloseTo tells whether a pattern has one quad, or a variable of the rows. */
  isCloseTo(pattern: number): boolean {
    const { size, variables } = this.patterns[pattern]!;
    if (size <= 1) return true;
    return [...variables].some((name) => this.rows.variables.has(name));
  }

  /**
   * grow estimates the rows after one more pattern, from the `size` of the join
   * of the rows so far with the patterns in `joined`.
   */
  grow(size: number, joined: readonly number[], next: number): number {
    const pattern = this.patterns[next]!;
    let grown = size * pattern.size;
    for (const name of pattern.variables) {
      if (grown === 0) return 0;
      const users = joined.filter((index) =>
        this.patterns[index]!.variables.has(name),
      );
      if (users.length > 0) {
        const { profiles, patterns } = this.sharedBy(name);
        const sides = users.map((index) => patterns.indexOf(index));
        grown *= profiles.growth(sides, patterns.indexOf(next)) / pattern.size;
      } else if (this.rows.variables.has(name)) {
        grown *= this.pairs(name, next) / this.rows.size / pattern.size;
      }
    }
    return Number.isNaN(grown) ? Number.POSITIVE_INFINITY : grown;
  }

  /** pairs counts the pairs of a row and a quad that agree on a variable. */
  private pairs(name: string, pattern: number): number {
    const rows = this.countsOfRows(name);
    const quads = this.countsOf(pattern, name);
    const fewer = rows.partial || quads.distinct < rows.distinct ? quads : rows;
    this.limits?.countWork(fewer.distinct);
    let pairs = 0;
    for (const key of fewer.keys()) pairs += rows.count(key) * quads.count(key);
    return pairs;
  }

  private sharedBy(name: string): SharedVariable {
    let shared = this.shared.get(name);
    if (shared === undefined) {
      const patterns = [...this.left].filter((index) =>
        this.patterns[index]!.variables.has(name),
      );
      const sides = patterns.map((index) => this.countsOf(index, name));
      const rows = this.rows.variables.has(name)
        ? this.countsOfRows(name)
        : undefined;
      const profiles = new ValueProfiles(sides, rows, this.limits);
      shared = { profiles, patterns };
      this.shared.set(name, shared);
    }
    return shared;
  }

  private countsOf(pattern: number, name: string): ValueCounts {
    return this.patterns[pattern]!.countsOf(name, this.limits);
  }

  private countsOfRows(name: string): ValueCounts {
    let counts = this.rowCounts.get(name);
    if (counts === undefined) {
      counts = this.rows.countsOf(name, this.limits);
      this.rowCounts.set(name, counts);
    }
    return counts;
  }
}
