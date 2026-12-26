import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import {
  type JoinRelation,
  patternRelation,
  rowsRelation,
  type ValueCounts,
} from "@/planner/join-relation.ts";
import type { QuadIndex } from "@/quad-index.ts";

/**
 * JoinSizes estimates how many rows a join gives, from how often each value
 * occurs in each pattern. For one shared variable that is exact, however uneven
 * the values are. For more variables it takes them as independent.
 *
 * An average, such as quads divided by distinct values, can't tell one large
 * city among many small ones from cities of equal size.
 */
export class JoinSizes {
  private rows: JoinRelation = rowsRelation([]);
  private readonly patterns: JoinRelation[];
  private readonly rowCounts = new Map<string, ValueCounts>();
  private readonly patternCounts = new Map<string, ValueCounts>();
  /** shares holds, by variable, the share of pairs that agree on it. */
  private readonly shares = new Map<string, Map<string, number>>();

  constructor(
    entries: ScanEntry[],
    indexes: QuadIndex[],
    rows: TermBinding[],
    private readonly limits?: ExecutionLimits,
  ) {
    this.patterns = entries.map((entry, index) =>
      patternRelation(entry, indexes[index]!),
    );
    this.startFrom(rows);
  }

  /** startFrom replaces the rows that the remaining patterns join with. */
  startFrom(rows: TermBinding[]): void {
    this.rows = rowsRelation(rows);
    this.rowCounts.clear();
    for (const name of this.rows.variables) this.shares.delete(name);
  }

  /** rowCount is the number of rows so far. */
  get rowCount(): number {
    return this.rows.size;
  }

  /** connects tells whether a pattern shares a variable with the rows so far. */
  connects(pattern: number): boolean {
    const { variables } = this.patterns[pattern]!;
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
      grown *= this.share(name, [...users, next]) / this.share(name, users);
    }
    return grown;
  }

  private share(name: string, joined: number[]): number {
    const sides = joined.length + (this.rows.variables.has(name) ? 1 : 0);
    if (sides < 2 || joined.length === 0) return 1;
    const known = this.shares.get(name) ?? new Map<string, number>();
    this.shares.set(name, known);
    const key = joined.sort((left, right) => left - right).join();
    let share = known.get(key);
    if (share === undefined) {
      share = this.countShare(name, joined);
      known.set(key, share);
    }
    return share;
  }

  private countShare(name: string, joined: number[]): number {
    const sides = joined.map((index) => this.countsOf(index, name));
    let pairs = 1;
    for (const index of joined) pairs *= this.patterns[index]!.size;
    if (this.rows.variables.has(name)) {
      sides.push(this.countsOfRows(name));
      pairs *= this.rows.size;
    }
    // Every value of the join is in each side that always has one.
    const smallest = sides
      .filter(({ partial }) => !partial)
      .reduce((best, side) => (side.distinct < best.distinct ? side : best));
    this.limits?.countWork(smallest.distinct * sides.length);
    let agreeing = 0;
    for (const key of smallest.keys()) {
      let product = 1;
      for (const side of sides) {
        product *= side.count(key);
        if (product === 0) break;
      }
      agreeing += product;
    }
    return agreeing / pairs;
  }

  private countsOf(index: number, name: string): ValueCounts {
    const key = `${index} ${name}`;
    let counts = this.patternCounts.get(key);
    if (counts === undefined) {
      counts = this.patterns[index]!.countsOf(name, this.limits);
      this.patternCounts.set(key, counts);
    }
    return counts;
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
