import type { Triple } from "@/parser/ast.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import type { PathEntry } from "@/evaluator/path-types.ts";
import { fallbackStats, withBlankNodes } from "@/planner/fallback-stats.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";
import { boundVariables, joinCostOver } from "@/planner/join-order-search.ts";
import { pathStats } from "@/planner/path-stats.ts";
import { addVariables, readsWholeGraph } from "@/planner/pattern-shape.ts";
import { patternText } from "@/planner/pattern-text.ts";

/** QueryPlan describes scans in execution order without returning bindings. */
export interface QueryPlan {
  patterns: PlannedPattern[];
  warnings: PlanWarning[];
  /** work is what running the query took; only `analyze` measures it. */
  work?: QueryWork;
}

/** GraphPlan is a plan, with the graph that is being evaluated. */
export interface GraphPlan extends QueryPlan {
  /** graph is what GRAPH selected; it is missing for the default graph. */
  graph?: string;
}

/** QueryWork counts what a whole request did, EXISTS and subqueries included. */
export interface QueryWork {
  /** How many times the engine asked the store for quads. */
  storeReads: number;
  /** Quads that the store gave, each time it gave them. */
  quadsRead: number;
  /** Rows that evaluation built, as `maxRows` counts them. */
  rowsBuilt: number;
}

/** PlannedPattern describes one scan and its estimated output cardinality. */
export interface PlannedPattern {
  pattern: string;
  /** The graph that GRAPH selected, as SPARQL writes it. */
  graph?: string;
  /** One-based position across all visited groups. */
  order: number;
  /**
   * Candidate quads or property-path endpoint pairs before joining, or null if
   * `analyze` did not have to read the pattern.
   */
  matches: number | null;
  /** Paths have no cardinality model. */
  estimatedRows: number | null;
  /** Rows the group had after joining this pattern; only `analyze` counts them. */
  rows?: number;
}

/** PlanWarning identifies a potentially expensive pattern. */
export interface PlanWarning {
  code: "UNBOUND_PATTERN" | "CROSS_JOIN";
  pattern: string;
  /** The graph that GRAPH selected, as SPARQL writes it. */
  graph?: string;
}

/** PlanGroup tracks which variables are available within one join chain. */
export class PlanGroup {
  private readonly subjects = new Set<string>();
  private readonly bound: Set<string>;
  private card: number;
  private started: boolean;
  private last?: PlannedPattern;

  constructor(
    private readonly plan: GraphPlan,
    bindings: TermBinding[],
  ) {
    this.bound = boundVariables(bindings);
    this.card = bindings.length;
    this.started = this.bound.size > 0;
  }

  scan(entry: ScanEntry, stats: PatternStats = fallbackStats(entry)): void {
    this.card = this.rowsAfter(entry, withBlankNodes(entry, stats));
    this.record(
      entry,
      entry.candidates.length,
      Number.isFinite(this.card) ? this.card : null,
    );
  }

  /** planned records a pattern whose join has an estimate already. */
  planned(entry: ScanEntry, estimatedRows: number): void {
    this.card = estimatedRows;
    this.record(
      entry,
      entry.unread === true ? null : entry.candidates.length,
      Number.isFinite(estimatedRows) ? estimatedRows : null,
    );
  }

  path(triple: Triple, entry: PathEntry): void {
    const stats = pathStats(entry);
    this.card = this.rowsAfter(triple, stats);
    this.record(triple, entry.pairs.length, null, stats.candidates);
  }

  /** joined records how many rows the join of the last pattern gave. */
  joined(rows: number): void {
    if (this.plan.work && this.last) this.last.rows = rows;
  }

  /** rowsAfter estimates the rows after joining a pattern. */
  private rowsAfter(triple: Triple, stats: PatternStats): number {
    return joinCostOver([...variablesOf(triple)], stats, {
      card: this.card,
      bound: this.bound,
    });
  }

  private warn(code: PlanWarning["code"], pattern: string): void {
    const warning: PlanWarning = { code, pattern };
    if (this.plan.graph !== undefined) warning.graph = this.plan.graph;
    this.plan.warnings.push(warning);
  }

  private record(
    triple: Triple,
    matches: number | null,
    estimatedRows: number | null,
    pathPairs = 0,
  ): void {
    const { subject, predicate, object } = triple;
    const pattern = [subject, predicate, object].map(patternText).join(" ");
    const names = variablesOf(triple);
    if (readsWholeGraph(triple)) this.warn("UNBOUND_PATTERN", pattern);
    // A pattern without variables is there or not, so it can't multiply rows.
    // Only a path can connect its two fixed ends more than once.
    const multiplies = names.size > 0 || pathPairs > 1;
    const sharedSubject =
      subject.termType === "NamedNode" && this.subjects.has(subject.value);
    if (
      multiplies &&
      this.started &&
      !sharedSubject &&
      ![...names].some((name) => this.bound.has(name))
    )
      this.warn("CROSS_JOIN", pattern);
    this.last = {
      pattern,
      order: this.plan.patterns.length + 1,
      matches,
      estimatedRows,
    };
    if (this.plan.graph !== undefined) this.last.graph = this.plan.graph;
    this.plan.patterns.push(this.last);
    if (!multiplies) return;
    if (subject.termType === "NamedNode") this.subjects.add(subject.value);
    this.started = true;
    for (const name of names) this.bound.add(name);
  }
}

function variablesOf({ subject, predicate, object }: Triple): Set<string> {
  const names = new Set<string>();
  addVariables(subject, names);
  if (!("pathType" in predicate)) addVariables(predicate, names);
  addVariables(object, names);
  return names;
}
