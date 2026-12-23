import type {
  Term,
  VariableTerm,
  Wildcard,
  Triple,
} from "@/parser/ast-terms.ts";
import type { Expression, ValuePatternRow } from "@/parser/ast-expressions.ts";
import type { Pattern } from "@/parser/ast-patterns.ts";

/** FromClause lists default and named graph sources. */
export interface FromClause {
  default: Term[];
  named: Term[];
}

/** Ordering pairs a sort expression with its direction. */
export interface Ordering {
  expression: Expression;
  descending?: boolean;
}

/** Grouping defines a grouping key and its optional alias. */
export interface Grouping {
  variable?: VariableTerm;
  expression: Expression;
}

/** VariableExpression binds a projected expression to a variable. */
export interface VariableExpression {
  termType: "VariableExpression";
  variable: VariableTerm;
  expression: Expression;
}

/**
 * QueryModifiers are the solution modifiers (and trailing `VALUES`) every
 * query form accepts in the SPARQL grammar.
 */
export interface QueryModifiers {
  group?: Grouping[];
  having?: Expression[];
  order?: Ordering[];
  limit?: number;
  offset?: number;
  values?: ValuePatternRow[];
}

/** SelectQuery projects solution mappings into result rows. */
export interface SelectQuery {
  type: "query";
  queryType: "SELECT";
  prefixes?: Record<string, string>;
  base?: string;
  variables: Array<VariableTerm | Wildcard | VariableExpression>;
  where?: Pattern[];
  group?: Grouping[];
  having?: Expression[];
  order?: Ordering[];
  limit?: number;
  offset?: number;
  values?: ValuePatternRow[];
  distinct?: boolean;
  reduced?: boolean;
  from?: FromClause;
}

/** AskQuery tests whether any solutions remain. */
export interface AskQuery extends QueryModifiers {
  type: "query";
  queryType: "ASK";
  prefixes?: Record<string, string>;
  base?: string;
  where?: Pattern[];
  from?: FromClause;
}

/** ConstructQuery instantiates a graph template for each solution. */
export interface ConstructQuery extends QueryModifiers {
  type: "query";
  queryType: "CONSTRUCT";
  prefixes?: Record<string, string>;
  base?: string;
  template?: Triple[];
  where?: Pattern[];
  from?: FromClause;
}

/** DescribeQuery selects resources whose outgoing triples form the result. */
export interface DescribeQuery extends QueryModifiers {
  type: "query";
  queryType: "DESCRIBE";
  prefixes?: Record<string, string>;
  base?: string;
  variables: Array<VariableTerm | Wildcard>;
  where?: Pattern[];
  from?: FromClause;
}

/** Query covers the four read-only query forms. */
export type Query = SelectQuery | AskQuery | ConstructQuery | DescribeQuery;
