import type { Term, VariableTerm, Triple } from "@/parser/ast-terms.ts";
import type { Expression, ValuePatternRow } from "@/parser/ast-expressions.ts";
import type { SelectQuery } from "@/parser/ast-queries.ts";

/** Pattern covers the operators allowed inside graph patterns. */
export type Pattern =
  | BgpPattern
  | FilterPattern
  | BindPattern
  | OptionalPattern
  | UnionPattern
  | GroupPattern
  | GraphPattern
  | MinusPattern
  | ServicePattern
  | ValuesPattern
  | QuadsPattern
  | SelectSubQuery;

/** BgpPattern groups triples matched as a basic graph pattern. */
export interface BgpPattern {
  type: "bgp";
  triples: Triple[];
}

/** BindPattern extends a solution with an expression result. */
export interface BindPattern {
  type: "bind";
  variable: VariableTerm;
  expression: Expression;
}

/** QuadsPattern groups template triples under a graph name. */
export interface QuadsPattern {
  type: "quads";
  name?: Term;
  triples?: Triple[];
  patterns?: Pattern[];
}

/** Quads covers the supported update template shapes. */
export type Quads = BgpPattern | GraphPattern | QuadsPattern;

/** FilterPattern keeps bindings that satisfy an expression. */
export interface FilterPattern {
  type: "filter";
  expression: Expression;
}

/** OptionalPattern preserves unmatched left-hand solutions. */
export interface OptionalPattern {
  type: "optional";
  patterns: Pattern[];
}

/** UnionPattern combines the solutions of alternative branches. */
export interface UnionPattern {
  type: "union";
  patterns: Pattern[];
}

/** GroupPattern nests a sequence of graph patterns. */
export interface GroupPattern {
  type: "group";
  patterns: Pattern[];
}

/** GraphPattern scopes its patterns to a named graph. */
export interface GraphPattern {
  type: "graph";
  name: Term;
  patterns: Pattern[];
  triples?: Triple[];
}

/** MinusPattern excludes compatible solutions with shared variables. */
export interface MinusPattern {
  type: "minus";
  patterns: Pattern[];
}

/** ServicePattern identifies a remote graph pattern and its endpoint. */
export interface ServicePattern {
  type: "service";
  name: Term;
  patterns: Pattern[];
  silent: boolean;
}

/** ValuesPattern supplies inline solution mappings. */
export interface ValuesPattern {
  type: "values";
  values: ValuePatternRow[];
}

/** SelectSubQuery embeds a SELECT query as a graph pattern. */
export type SelectSubQuery = SelectQuery;
