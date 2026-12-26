import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { joinTriplePattern } from "@/evaluator/join-triple-pattern.ts";
import type { JoinRelation } from "@/planner/join-relation.ts";
import { JoinSizes } from "@/planner/join-sizes.ts";
import { nextJoins, searchOrder } from "@/planner/plan-joins.ts";
import type { PlanGroup } from "@/planner/query-plan.ts";
import type { QuadIndex } from "@/quad-index.ts";

/** GroupPattern is a pattern with the index and sizes of its quads. */
interface GroupPattern {
  entry: ScanEntry;
  index: QuadIndex;
  relation: JoinRelation;
}

/**
 * GroupJoin joins rows with connected patterns, one at a time. After each join it
 * plans the rest again from the real rows, as an estimate can't see how variables
 * depend on each other.
 */
export class GroupJoin {
  private readonly sizes: JoinSizes;
  private readonly left: number[];
  private readonly isAlone: boolean;
  private planned: number[] = [];
  /** built is how many rows the joins so far gave. */
  private built = 0;

  constructor(
    private readonly patterns: GroupPattern[],
    public rows: TermBinding[],
    private readonly prebuiltIndex: QuadIndex | null,
    private readonly plan?: PlanGroup,
    private readonly limits?: ExecutionLimits,
  ) {
    this.isAlone =
      patterns.length === 1 && rows.length === 1 && isEmptyRow(rows[0]!);
    const relations = patterns.map(({ relation }) => relation);
    this.sizes = new JoinSizes(relations, rows, limits);
    this.left = patterns.map((_, index) => index);
  }

  /** done tells whether every pattern is joined. */
  get done(): boolean {
    return this.left.length === 0;
  }

  /**
   * needsJoin tells whether there is a join to do before combining the groups. A
   * pattern that shares nothing is joined with the rows of the others instead.
   */
  get needsJoin(): boolean {
    return !this.done && !this.isAlone;
  }

  /** size is how many rows the group adds to each row of the others. */
  get size(): number {
    return this.isAlone && !this.done
      ? this.patterns[0]!.relation.size
      : this.rows.length;
  }

  /** nextSize estimates the rows after the next join. */
  nextSize(): number {
    return this.sizes.grow(this.rows.length, [], this.next());
  }

  /** joinNext joins the pattern that comes next in the plan. */
  joinNext(): void {
    const next = this.next();
    this.planned.shift();
    this.left.splice(this.left.indexOf(next), 1);
    const { entry, index: own } = this.patterns[next]!;
    this.plan?.planned(entry, this.sizes.grow(this.rows.length, [], next));
    // What planning has indexed is smaller than an index of the whole store.
    const index =
      own.bySubject || own.byObject ? own : (this.prebuiltIndex ?? own);
    this.rows = joinTriplePattern(this.rows, entry, index, null, this.limits);
    this.plan?.joined(this.rows.length);
    this.built += this.rows.length;
    if (!this.done) this.sizes.joined(next, this.rows);
  }

  /** builtNext estimates how many rows all joins gave after the next one. */
  builtNext(): number {
    return this.built + this.nextSize();
  }

  /** pairWith combines each row of the group with each row of the other groups. */
  pairWith(others: TermBinding[]): TermBinding[] {
    if (!this.done) {
      this.rows = others;
      this.joinNext();
      return this.rows;
    }
    if (others.length === 1 && isEmptyRow(others[0]!)) return this.rows;
    const pairs: TermBinding[] = [];
    for (const other of others) {
      for (const row of this.rows) {
        const pair: TermBinding = { ...other, ...row };
        // With one row on the other side, the new rows replace the old ones.
        if (others.length === 1) this.limits?.countCopy(pair);
        else this.limits?.countRow(pair);
        pairs.push(pair);
      }
    }
    return pairs;
  }

  /** skipRest records the patterns that need no join, as there are no rows. */
  skipRest(): void {
    for (const pattern of this.left) {
      this.plan?.planned(this.patterns[pattern]!.entry, 0);
      this.plan?.joined(0);
    }
  }

  /**
   * showOrder records the order that estimates alone give, and joins nothing. The
   * rows of earlier groups are in `others`; it returns them times its own.
   */
  showOrder(others: number): number {
    const joined: number[] = [];
    let size = others * this.sizes.rowCount;
    const { length } = this.left;
    for (const next of searchOrder(
      this.left,
      this.sizes,
      length,
      this.limits,
    )) {
      size = this.sizes.grow(size, joined, next);
      joined.push(next);
      this.plan?.planned(this.patterns[next]!.entry, size);
    }
    return size;
  }

  private next(): number {
    if (this.planned.length === 0) {
      this.planned =
        this.left.length > 1
          ? nextJoins(this.left, this.sizes, this.limits)
          : [...this.left];
    }
    return this.planned[0]!;
  }
}

/** isEmptyRow tells whether a row has no variable. */
function isEmptyRow(row: TermBinding): boolean {
  return Object.keys(row).length === 0;
}
