import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";

/** GraphRef names the graphs an update operation reads or clears. */
export type GraphRef = {
  default?: boolean;
  named?: boolean;
  all?: boolean;
  name?: SparqlTerm;
};

/**
 * GraphSpec is the graph-target shape the parser builds for CLEAR/DROP (a
 * keyword flag: default / named / all) and for COPY/MOVE/ADD (type "graph" plus
 * either a default flag or a name). The AST types declare the type-keyed form
 * while the parser emits the flag form, so both are read here.
 */
interface GraphSpec {
  type?: "graph" | "default" | "named" | "all";
  default?: boolean;
  named?: boolean;
  all?: boolean;
  name?: SparqlTerm;
}

/**
 * graphRefOf converts a grammar graph spec into a GraphRef. The flags are read
 * first because that is the shape the parser emits; the type-keyed arms cover
 * the declared AST form.
 */
export function graphRefOf(spec: GraphSpec): GraphRef {
  if (spec.default === true || spec.type === "default") {
    return { default: true };
  }
  if (spec.named === true || spec.type === "named") {
    return { named: true };
  }
  if (spec.all === true || spec.type === "all") {
    return { all: true };
  }
  return spec.name === undefined ? { default: true } : { name: spec.name };
}
