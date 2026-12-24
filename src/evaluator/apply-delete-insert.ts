import type { RdfBlankNode, RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  InsertDeleteOperation,
  Pattern,
  Term as SparqlTerm,
} from "@/parser/sparql-parser.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { buildDatasetStore, GraphScopedStore } from "@/quad-store.ts";
import { requireQuadGraph } from "@/term/quad-narrow.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import {
  holdsTripleTermSubject,
  insertsLostBy,
  lostReplacementError,
} from "@/evaluator/triple-term-subjects.ts";
import { templateWork } from "@/evaluator/update-template.ts";
import type { UpdateState } from "@/evaluator/apply-operation.ts";
import { deleteMatches } from "@/evaluator/delete-matches.ts";
import { instantiateInsertPattern } from "@/evaluator/instantiate-insert-pattern.ts";

/**
 * applyDeleteInsert handles INSERT WHERE, DELETE WHERE, and DELETE/INSERT
 * (sparqljs normalizes all three to "insertdelete", with empty insert or
 * delete arrays as appropriate). The WHERE clause is evaluated once, then
 * all deletions are applied, then all insertions, per SPARQL semantics.
 */
export async function applyDeleteInsert(
  state: UpdateState,
  operation: InsertDeleteOperation,
  add: (item: RdfQuad) => void,
  remove: (item: RdfQuad) => void,
  baseIri?: string,
  limits?: ExecutionLimits,
): Promise<void> {
  const withGraph = operation.graph
    ? sparqlTermToRdfTerm(operation.graph)
    : null;

  let evaluator = state.bgpEvaluator;
  if (operation.using) {
    const usingObj = operation.using as unknown as {
      default?: SparqlTerm[];
      named?: SparqlTerm[];
    };
    const defaultTerms = usingObj.default ?? [];
    const namedTerms = usingObj.named ?? [];
    const dataset = await buildDatasetStore(
      state.source,
      defaultTerms.map((t) => sparqlTermToRdfTerm(t)),
      namedTerms.map((t) => sparqlTermToRdfTerm(t)),
      limits,
    );
    evaluator = state.bgpEvaluator.forStore(dataset);
  } else if (withGraph !== null) {
    const scopedStore = new GraphScopedStore(
      state.source,
      requireQuadGraph(withGraph),
    );
    evaluator = state.bgpEvaluator.forStore(scopedStore);
  }

  const bindings = await evaluator.evaluateBgp(
    operation.where ?? [],
    baseIri,
    limits,
  );

  await applyDeletes(state, operation, bindings, remove, withGraph, limits);
  limits?.check();
  const insertWork = templateWork(operation.insert ?? []);
  for (const binding of bindings) {
    limits?.countWork(insertWork);
    const bnodeMap = new Map<string, RdfBlankNode>();
    for (const pattern of operation.insert ?? []) {
      for (const item of instantiateInsertPattern(
        pattern,
        binding,
        bnodeMap,
        withGraph,
      )) {
        add(item);
      }
    }
  }
}

/**
 * applyDeletes removes what the DELETE templates match. If some solutions lose
 * an insert to a triple term subject, the quads to remove are found first, and
 * nothing is removed when such a solution would delete a triple of that kind.
 */
async function applyDeletes(
  state: UpdateState,
  operation: InsertDeleteOperation,
  bindings: TermBinding[],
  remove: (item: RdfQuad) => void,
  withGraph: RdfTerm | null,
  limits?: ExecutionLimits,
): Promise<void> {
  const patterns = operation.delete ?? [];
  const inserts = operation.insert ?? [];
  const lost =
    patterns.length === 0 || inserts.length === 0
      ? new Set<TermBinding>()
      : insertsLostBy(inserts, bindings);
  const held: RdfQuad[] = [];
  const removeOrHold =
    lost.size === 0 ? remove : (item: RdfQuad) => void held.push(item);
  const check = (item: RdfQuad, binding: TermBinding): void => {
    if (lost.has(binding) && holdsTripleTermSubject(item)) {
      throw lostReplacementError();
    }
  };
  for (const pattern of patterns) {
    limits?.check();
    await deleteMatches(
      state,
      pattern,
      bindings,
      removeOrHold,
      withGraph,
      limits,
      lost.size === 0 ? undefined : check,
    );
  }
  for (const item of held) {
    remove(item);
  }
}

/**
 * applyDeleteWhere handles the DELETE WHERE shorthand, where the delete
 * template is also the WHERE pattern.
 */
export async function applyDeleteWhere(
  state: UpdateState,
  operation: InsertDeleteOperation,
  remove: (item: RdfQuad) => unknown,
  baseIri?: string,
  limits?: ExecutionLimits,
): Promise<void> {
  const wherePatterns = (operation.delete ?? []) as Pattern[];
  const bindings = await state.bgpEvaluator.evaluateBgp(
    wherePatterns,
    baseIri,
    limits,
  );
  for (const pattern of operation.delete ?? []) {
    limits?.check();
    await deleteMatches(state, pattern, bindings, remove, null, limits);
  }
}
