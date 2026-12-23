import type { Term, Wildcard } from "@/parser/ast-terms.ts";
import type { Pattern } from "@/parser/ast-patterns.ts";

/** Expression is a term or an expression evaluated against a binding. */
export type Expression =
  | OperationExpression
  | ExistsExpression
  | MembershipExpression
  | FunctionCallExpression
  | AggregateExpression
  | Term;

/** OperationExpression applies an operator to its arguments. */
export interface OperationExpression {
  type: "operation";
  operator: string;
  args: Expression[];
}

/**
 * ExistsExpression is `EXISTS { ... }` / `NOT EXISTS { ... }`: its single
 * argument is the group graph pattern, not an expression.
 */
export interface ExistsExpression {
  /**
   * type is its own discriminant, not "operation": the evaluator and the
   * expression walkers switch on it to reach `patterns`, so the native
   * compiler (scriptc) never has to narrow a value out of the operation
   * argument union by assertion.
   */
  type: "exists";
  operator: "exists" | "notexists";
  /**
   * patterns is the EXISTS group's pattern list. It is a distinct field, not
   * an `args` arm, so the evaluator narrows with `in` instead of casting a
   * value out of the operation-argument union — a cast the native compiler
   * (scriptc) cannot represent.
   */
  patterns: Pattern[];
}

/**
 * MembershipExpression is `x IN (...)` / `x NOT IN (...)`: its arguments are
 * the tested expression and the list of candidate expressions.
 */
export interface MembershipExpression {
  /** type is its own discriminant; see ExistsExpression. */
  type: "membership";
  operator: "in" | "notin";
  /** subject is the tested expression. */
  subject: Expression;
  /** candidates are the IN list's expressions. */
  candidates: Expression[];
}

/** FunctionCallExpression calls an IRI-named function. */
export interface FunctionCallExpression {
  type: "functionCall";
  function: string | Term;
  args: Expression[];
  /** distinct is set by the parser for `f(DISTINCT ...)` argument lists. */
  distinct?: boolean;
}

/** AggregateExpression computes a value across a group of solutions. */
export interface AggregateExpression {
  type: "aggregate";
  aggregation: string;
  /** expression is the aggregated expression, or the wildcard for `COUNT(*)`. */
  expression: Expression | Wildcard;
  /**
   * wildcard marks `COUNT(*)`. It is a flag rather than a re-inspection of
   * `expression` because the native compiler (scriptc) cannot re-box the
   * Wildcard record into the `Expression | Wildcard` union at evaluation
   * time: the record was built inside the parser's dynamic value union.
   */
  wildcard?: boolean;
  distinct: boolean;
  separator?: string;
}

/** ValuePatternRow maps VALUES variables to terms or UNDEF. */
export type ValuePatternRow = Record<string, Term | undefined>;
