import type { RdfBlankNode, RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { UpdateOperation } from "@/parser/sparql-parser.ts";
import type { BgpEvaluator } from "@/evaluator/bgp-evaluator.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { QUAD_BYTES, STORED_QUAD_BYTES } from "@/evaluator/term-size.ts";
import { graphRefOf } from "@/evaluator/graph-ref.ts";
import type { UpdateEvaluatorOptions } from "@/evaluator/update-evaluator.ts";
import {
  fetchGraphQuads,
  applyClear,
  addQuads,
  sameGraphRef,
} from "@/evaluator/fetch-graph-quads.ts";
import { applyLoad } from "@/evaluator/apply-load.ts";
import {
  applyDeleteInsert,
  applyDeleteWhere,
} from "@/evaluator/apply-delete-insert.ts";
import { patternQuads } from "@/evaluator/pattern-quads.ts";

/** UpdateState binds each operation to its current transaction view. */
export interface UpdateState {
  readonly options: UpdateEvaluatorOptions;
  readonly source: RdfSource<RdfQuad>;
  readonly bgpEvaluator: BgpEvaluator;
}

/**
 * applyOperation routes one update operation to the given add/remove sinks.
 * Each quad it computes, copies or finds to delete counts as a row; the quads
 * written out in INSERT DATA and DELETE DATA do not.
 */
export async function applyOperation(
  state: UpdateState,
  operation: UpdateOperation,
  add: (item: RdfQuad) => void,
  remove: (item: RdfQuad) => void,
  baseIri?: string,
  limits?: ExecutionLimits,
): Promise<void> {
  // The changes of earlier operations are held once more, to read them.
  const copies = state.source === state.options.store ? 1 : 2;
  const addRow = (item: RdfQuad): void => {
    limits?.countChange(item, copies * (STORED_QUAD_BYTES + QUAD_BYTES));
    add(item);
  };
  const removeRow = (item: RdfQuad): void => {
    limits?.countChange(item, QUAD_BYTES);
    remove(item);
  };
  const opType: string | undefined = operation.updateType ?? operation.type;
  if (opType === undefined) {
    throw new Error(`Unsupported SPARQL update operation: missing type`);
  }
  // The update AST carries two discriminants: updateType on the
  // insert/delete family and type on the rest. Narrow on the real field in
  // each branch instead of viewing the operation as a record: every read
  // through a record view is an unknown that needs a checked cast, and
  // scriptc has no layout for that conversion.
  if (operation.updateType !== undefined) {
    switch (operation.updateType) {
      case "insert": {
        const bnodeMap = new Map<string, RdfBlankNode>();
        for (const pattern of operation.insert ?? []) {
          for (const item of patternQuads(pattern, bnodeMap)) {
            add(item);
          }
        }
        return;
      }
      case "delete": {
        for (const pattern of operation.delete ?? []) {
          for (const item of patternQuads(pattern, null)) {
            remove(item);
          }
        }
        return;
      }
      case "insertdelete": {
        await applyDeleteInsert(
          state,
          operation,
          addRow,
          removeRow,
          baseIri,
          limits,
        );
        return;
      }
      case "deletewhere": {
        await applyDeleteWhere(state, operation, removeRow, baseIri, limits);
        return;
      }
      default:
        throw new Error(
          `Unsupported SPARQL update operation: ${operation.updateType}`,
        );
    }
  }
  switch (operation.type) {
    case "clear":
    case "drop": {
      await applyClear(state, graphRefOf(operation.graph), removeRow, limits);
      return;
    }
    case "create": {
      return;
    }
    case "add":
    case "copy":
    case "move": {
      const source = graphRefOf(operation.source);
      const destination = graphRefOf(operation.destination);
      if (operation.type === "move" && sameGraphRef(source, destination))
        return;
      // Snapshot before clearing so COPY to the same graph preserves its quads.
      const quads = await fetchGraphQuads(state, source, limits);
      if (operation.type !== "add")
        await applyClear(state, destination, removeRow, limits);
      addQuads(quads, destination, addRow);
      if (operation.type === "move")
        await applyClear(state, source, removeRow, limits);
      return;
    }
    case "load": {
      if (operation.type !== "load") {
        throw new Error("Unsupported SPARQL update operation: load");
      }
      const sourceIri =
        operation.source.termType === "NamedNode"
          ? operation.source.value
          : undefined;
      await applyLoad(
        state,
        {
          silent: operation.silent,
          source: sourceIri,
          destination: operation.destination,
        },
        addRow,
        baseIri,
        limits,
      );
      return;
    }
    default:
      throw new Error(`Unsupported SPARQL update operation: ${opType}`);
  }
}
