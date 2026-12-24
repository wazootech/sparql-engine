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

function variables(value: Term, names: Set<string>): void {
  if (value.termType === "Variable") names.add(value.value);
  if (value.termType === "BlankNode") names.add("_:" + value.value);
  if (value.termType === "Quad") {
    variables(value.subject, names);
    variables(value.predicate, names);
    variables(value.object, names);
  }
}

/** PlanGroup tracks which variables are available within one join chain. */
export class PlanGroup {
  private readonly subjects = new Set<string>();
  private readonly bound: Set<string>;
  private card: number;
  private started: boolean;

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

  path(triple: Triple, matches: number): void {
    this.record(triple, matches, null);
    this.card *= matches;
  }

  private record(
    triple: Triple,
    matches: number,
    estimatedRows: number | null,
  ): void {
    const { subject, predicate, object } = triple;
    const pattern = [subject, predicate, object].map(display).join(" ");
    const names = new Set<string>();
    variables(subject, names);
    variables(object, names);
    if (!("pathType" in predicate)) {
      variables(predicate, names);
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
    this.plan.patterns.push({
      pattern,
      order: this.plan.patterns.length + 1,
      matches,
      estimatedRows,
    });
    this.started = true;
    for (const name of names) this.bound.add(name);
  }
}
