import type { Triple, Term, TriplePredicate } from "@/parser/ast.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import {
  fallbackStats,
  type PatternStats,
} from "@/planner/pattern-statistics.ts";
import {
  boundVariables,
  estimatedJoinCost,
} from "@/planner/join-order-search.ts";
import { term } from "@/serialize/turtle-term.ts";

/** QueryPlan describes scans in execution order without returning bindings. */
export interface QueryPlan {
  patterns: PlannedPattern[];
  warnings: PlanWarning[];
  /** work is what running the query took; only `analyze` measures it. */
  work?: QueryWork;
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
  /** One-based position across all visited groups. */
  order: number;
  /** Candidate quads or property-path endpoint pairs before joining. */
  matches: number;
  /** Paths have no cardinality model. */
  estimatedRows: number | null;
  /** Rows the group had after joining this pattern; only `analyze` counts them. */
  rows?: number;
}

/** PlanWarning identifies a potentially expensive pattern. */
export interface PlanWarning {
  code: "UNBOUND_PATTERN" | "CROSS_JOIN";
  pattern: string;
}

function display(value: TriplePredicate): string {
  if ("pathType" in value) {
    const operator = value.pathType;
    const children = value.items.map((item) =>
      "pathType" in item ? "(" + display(item) + ")" : display(item),
    );
    if (operator === "|" || operator === "/") return children.join(operator);
    if (operator === "!" || operator === "^") return operator + children[0];
    return children[0] + operator;
  }
  if (value.termType === "Variable") return "?" + value.value;
  if (value.termType === "Quad")
    return (
      "<<( " +
      [value.subject, value.predicate, value.object].map(display).join(" ") +
      " )>>"
    );
  return term(value, new Map());
}

/** addVariables adds the variables of a term, with blank nodes and a triple term's. */
export function addVariables(value: Term, names: Set<string>): void {
  if (value.termType === "Variable") names.add(value.value);
  if (value.termType === "BlankNode") names.add("_:" + value.value);
  if (value.termType === "Quad") {
    addVariables(value.subject, names);
    addVariables(value.predicate, names);
    addVariables(value.object, names);
  }
}

/** PlanGroup tracks which variables are available within one join chain. */
export class PlanGroup {
  private readonly subjects = new Set<string>();
  private readonly bound: Set<string>;
  private card: number;
  private started: boolean;
  private last?: PlannedPattern;

  constructor(
    private readonly plan: QueryPlan,
    bindings: TermBinding[],
  ) {
    this.bound = boundVariables(bindings);
    this.card = bindings.length;
    this.started = this.bound.size > 0;
  }

  scan(entry: ScanEntry, stats: PatternStats = fallbackStats(entry)): void {
    this.card = estimatedJoinCost(entry, stats, {
      card: this.card,
      bound: this.bound,
    });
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
      entry.candidates.length,
      Number.isFinite(estimatedRows) ? estimatedRows : null,
    );
  }

  path(triple: Triple, matches: number): void {
    this.record(triple, matches, null);
    this.card *= matches;
  }

  /** joined records how many rows the join of the last pattern gave. */
  joined(rows: number): void {
    if (this.plan.work && this.last) this.last.rows = rows;
  }

  private record(
    triple: Triple,
    matches: number,
    estimatedRows: number | null,
  ): void {
    const { subject, predicate, object } = triple;
    const pattern = [subject, predicate, object].map(display).join(" ");
    const names = new Set<string>();
    addVariables(subject, names);
    addVariables(object, names);
    if (!("pathType" in predicate)) {
      addVariables(predicate, names);
      if (
        [subject, predicate, object].every(
          (item) => item.termType === "Variable",
        )
      )
        this.plan.warnings.push({ code: "UNBOUND_PATTERN", pattern });
    }
    const sharedSubject =
      subject.termType === "NamedNode" && this.subjects.has(subject.value);
    if (subject.termType === "NamedNode") this.subjects.add(subject.value);
    if (
      this.started &&
      !sharedSubject &&
      ![...names].some((name) => this.bound.has(name))
    )
      this.plan.warnings.push({ code: "CROSS_JOIN", pattern });
    this.last = {
      pattern,
      order: this.plan.patterns.length + 1,
      matches,
      estimatedRows,
    };
    this.plan.patterns.push(this.last);
    this.started = true;
    for (const name of names) this.bound.add(name);
  }
}
