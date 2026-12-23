import type { Term } from "@/parser/ast-terms.ts";
import type { Pattern } from "@/parser/ast-patterns.ts";
import type { FromClause, Query } from "@/parser/ast-queries.ts";

/** GraphOrDefault selects one named graph or the default graph. */
export interface GraphOrDefault {
  type: "graph" | "default";
  name?: Term;
}

/** GraphRefAll also supports NAMED and ALL graph sets. */
export interface GraphRefAll {
  type: "graph" | "default" | "named" | "all";
  name?: Term;
}

/** InsertDeleteOperation describes data changes and optional WHERE bindings. */
export interface InsertDeleteOperation {
  updateType:
    "insert" | "delete" | "deletewhere" | "deleteinsert" | "insertdelete";
  type?: undefined;
  graph?: Term;
  insert?: Pattern[];
  delete?: Pattern[];
  where?: Pattern[];
  using?: FromClause;
}

/** ClearDropOperation targets graphs for CLEAR or DROP. */
export interface ClearDropOperation {
  type: "clear" | "drop";
  updateType?: undefined;
  silent?: boolean;
  graph: GraphRefAll;
}

/** CreateOperation requests creation of a named graph. */
export interface CreateOperation {
  type: "create";
  updateType?: undefined;
  silent?: boolean;
  graph: GraphOrDefault;
}

/** CopyMoveOperation specifies the source and destination for a graph transfer. */
export interface CopyMoveOperation {
  type: "copy" | "move" | "add";
  updateType?: undefined;
  silent?: boolean;
  source: GraphOrDefault;
  destination: GraphOrDefault;
}

/** LoadOperation identifies a document to load and its optional destination. */
export interface LoadOperation {
  type: "load";
  updateType?: undefined;
  silent?: boolean;
  source: Term;
  destination?: Term;
}

/** UpdateOperation is a single step in a SPARQL update request. */
export type UpdateOperation =
  | InsertDeleteOperation
  | ClearDropOperation
  | CreateOperation
  | CopyMoveOperation
  | LoadOperation;

/** UpdateQuery groups update operations in execution order. */
export interface UpdateQuery {
  type: "update";
  prefixes?: Record<string, string>;
  /**
   * base is the effective base IRI the grammar recorded at parse time (the
   * query's BASE directive, or the parser's base option when there is no
   * directive). Update ASTs carry it like query ASTs.
   */
  base?: string;
  updates: UpdateOperation[];
}

/** SparqlQuery is a parsed query or update request. */
export type SparqlQuery = Query | UpdateQuery;
