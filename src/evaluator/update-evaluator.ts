import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadGraph,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
  RdfSource,
  RdfStore,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type {
  InsertDeleteOperation,
  Pattern,
  Term as SparqlTerm,
  Triple,
  UpdateOperation,
  UpdateQuery,
} from "@/parser/sparql-parser.ts";
import type { WazooSparqlTransaction } from "@/wazoo-sparql-engine.ts";

import { fetchRemoteDocument } from "@/evaluator/load-remote.ts";
import type { LoadPolicy } from "@/evaluator/load-policy.ts";
import {
  BgpEvaluator,
  type BgpEvaluatorOptions,
} from "@/evaluator/bgp-evaluator.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { defaultReadTextFile } from "@/evaluator/read-text-file.ts";
import { QUAD_BYTES, STORED_QUAD_BYTES } from "@/evaluator/term-size.ts";
import {
  buildDatasetStore,
  buildQuadIndex,
  GraphScopedStore,
  matchQuads,
  probeQuadIndex,
  simplePredicate,
} from "@/quad-store.ts";
import { quadDedupKey, requireQuadGraph } from "@/term/quad-narrow.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { isTemplateTriple } from "@/evaluator/query-forms.ts";
import { graphRefOf, type GraphRef } from "@/evaluator/graph-ref.ts";
import {
  templateGraph,
  templateWork,
  triplesWork,
  templateTriples,
} from "@/evaluator/update-template.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import {
  MemoryTransaction,
  writableMemoryStore,
} from "@/store/memory-transaction.ts";
import { PendingChangesStore } from "@/store/pending-changes-store.ts";

const { blankNode, quad, defaultGraph } = DataFactory;

/**
 * QuadWriteStore is the minimal write surface an update-capable store must
 * expose beyond RdfStore's read-only interface. MemoryStore and the
 * durable Worlds backends (SqliteStore in @wazootech/worlds-sqlite,
 * D1RdfjsStore in @wazootech/worlds-cloudflare) all satisfy it.
 */
export type QuadWriteStore = RdfStore & {
  addQuad(item: RdfQuad): void;
  removeQuad(item: RdfQuad): void;
};

/**
 * UpdateEvaluatorOptions configures UpdateEvaluator.
 */
export interface UpdateEvaluatorOptions extends BgpEvaluatorOptions {
  /** store is the RDFJS store to apply updates to. */
  store: RdfStore;

  /**
   * createTransaction is an optional factory for durable backends that need
   * their writes buffered and committed atomically. When provided, every
   * update runs through one transaction. When omitted, updates are applied
   * directly to the store, which must support addQuad/removeQuad.
   */
  createTransaction?: () => WazooSparqlTransaction;

  /**
   * readTextFile reads a local file for `LOAD <file://...>`. Defaults to
   * Deno's reader when running under Deno; elsewhere (Node, Bun, native
   * builds) pass one, e.g. `(path) => readFile(path, "utf8")` from
   * `node:fs/promises`. Injected so the package graph stays free of `node:`
   * imports and browser bundles never reference a filesystem module.
   */
  readTextFile?: (path: string) => Promise<string>;

  /**
   * loadPolicy governs `LOAD <http(s)://...>`. Absent, remote LOAD is
   * denied; see LoadPolicy.
   */
  loadPolicy?: LoadPolicy;
}

/**
 * LoadInput is what applyLoad reads. The parser supplies a LOAD's IRI term and
 * optional INTO graph; a hand-built request may instead carry the source as a
 * bare IRI string, so the source stays unknown until it is read defensively.
 */
interface LoadInput {
  silent?: boolean;
  source?: string;
  destination?: SparqlTerm;
}

/**
 * ResolvedTemplateTerm is the result of resolving one template position
 * against a solution binding.
 */
type ResolvedTemplateTerm =
  | { kind: "wildcard" } // DELETE template blank node: matches any term
  | { kind: "value"; term: RdfTerm }
  | { kind: "skip" }; // unbound template variable: triple not instantiated

// See docs/05-testing.md for the Comunica version.
/**
 * UpdateEvaluator executes SPARQL 1.1 Update operations against an RDFJS
 * store. It supports INSERT DATA and DELETE DATA (including named graph
 * templates and composite updates), plus the WHERE forms â€” INSERT WHERE,
 * DELETE WHERE, and DELETE/INSERT â€” whose patterns are evaluated with the
 * BgpEvaluator and whose templates are instantiated per solution.
 *
 * Template semantics follow SPARQL 1.1 Update: variables in templates bind to
 * the WHERE solution (an unbound variable skips that triple), blank nodes in
 * INSERT templates are fresh per solution, and blank nodes in DELETE
 * templates match any term. (Comunica rejects DELETE-template blank nodes at
 * parse time, so that last behavior is spec-driven rather than parity-tested.)
 */
export class UpdateEvaluator {
  private readonly bgpEvaluator: BgpEvaluator;

  /**
   * The operations read from `source`. It is the store itself, except while one
   * transaction holds the changes of several operations.
   */
  public constructor(
    private readonly options: UpdateEvaluatorOptions,
    private readonly source: RdfSource<RdfQuad> = options.store,
  ) {
    this.bgpEvaluator = new BgpEvaluator(source, options);
  }

  /**
   * executeUpdate applies a parsed SPARQL update request to the store. The
   * optional baseIri is the request-level base (Fork B, recorded on #117):
   * it resolves relative LOAD source IRIs and is the base for relative IRIs
   * inside the loaded document, while a BASE directive in the query wins
   * over it.
   *
   * An update stopped by a limit writes nothing. Without createTransaction, an
   * update with a limit is held back as a whole; one without writes as it goes,
   * so one that fails keeps the operations before it.
   *
   * It resolves with what the transaction's commit resolved with, if anything.
   */
  public async executeUpdate(
    ast: UpdateQuery,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<unknown> {
    const transaction = this.options.createTransaction?.();
    if (transaction) {
      try {
        await this.applyTogether(
          ast.updates,
          (item) => void transaction.add(item),
          (item) => void transaction.delete(item),
          baseIri,
          limits,
        );
        limits?.check();
        return await transaction.commit();
      } catch (error) {
        transaction.rollback();
        throw error;
      }
    }

    const store = writableMemoryStore(this.options.store);
    if (limits?.isSet !== true) {
      for (const operation of ast.updates) {
        limits?.check();
        await this.applyOperation(
          operation,
          (item) => void store.addQuad(item),
          (item) => void store.removeQuad(item),
          baseIri,
          limits,
        );
      }
      return;
    }
    const changes = new MemoryTransaction(store);
    await this.applyTogether(
      ast.updates,
      (item) => changes.add(item),
      (item) => changes.delete(item),
      baseIri,
      limits,
    );
    limits.check();
    changes.commit();
  }

  /**
   * applyTogether routes operations to sinks that buffer. A later one
   * finds the changes of the earlier ones through `pending`. One operation alone
   * reads the store directly.
   */
  private async applyTogether(
    operations: UpdateOperation[],
    add: (item: RdfQuad) => void,
    remove: (item: RdfQuad) => void,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<void> {
    const pending =
      operations.length > 1
        ? new PendingChangesStore(this.options.store, limits)
        : undefined;
    const evaluator =
      pending === undefined ? this : new UpdateEvaluator(this.options, pending);
    for (const operation of operations) {
      limits?.check();
      await evaluator.applyOperation(
        operation,
        (item) => {
          add(item);
          pending?.add(item);
        },
        (item) => {
          remove(item);
          pending?.delete(item);
        },
        baseIri,
        limits,
      );
    }
  }

  /**
   * applyOperation routes one update operation to the given add/remove sinks.
   * Each quad it computes, copies or finds to delete counts as a row; the quads
   * written out in INSERT DATA and DELETE DATA do not.
   */
  private async applyOperation(
    operation: UpdateOperation,
    add: (item: RdfQuad) => void,
    remove: (item: RdfQuad) => void,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<void> {
    // The changes of earlier operations are held once more, to read them.
    const copies = this.source === this.options.store ? 1 : 2;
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
            for (const item of this.patternQuads(pattern, bnodeMap)) {
              add(item);
            }
          }
          return;
        }
        case "delete": {
          for (const pattern of operation.delete ?? []) {
            for (const item of this.patternQuads(pattern, null)) {
              remove(item);
            }
          }
          return;
        }
        case "insertdelete": {
          await this.applyDeleteInsert(
            operation,
            addRow,
            removeRow,
            baseIri,
            limits,
          );
          return;
        }
        case "deletewhere": {
          await this.applyDeleteWhere(operation, removeRow, baseIri, limits);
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
        await this.applyClear(graphRefOf(operation.graph), removeRow, limits);
        return;
      }
      case "create": {
        return;
      }
      case "add": {
        const added = graphRefOf(operation.source);
        this.addQuads(
          await this.fetchGraphQuads(added, limits),
          graphRefOf(operation.destination),
          addRow,
        );
        return;
      }
      case "copy": {
        // Snapshot the source before clearing the destination so COPYing a
        // graph to itself is a no-op rather than an emptying.
        const sourceRef = graphRefOf(operation.source);
        const destRef = graphRefOf(operation.destination);
        const sourceQuads = await this.fetchGraphQuads(sourceRef, limits);
        await this.applyClear(destRef, removeRow, limits);
        this.addQuads(sourceQuads, destRef, addRow);
        return;
      }
      case "move": {
        // MOVEing a graph to itself is a no-op (SPARQL 1.1 Update A3.3.3).
        const sourceRef = graphRefOf(operation.source);
        const destRef = graphRefOf(operation.destination);
        if (this.sameGraphRef(sourceRef, destRef)) {
          return;
        }
        const sourceQuads = await this.fetchGraphQuads(sourceRef, limits);
        await this.applyClear(destRef, removeRow, limits);
        this.addQuads(sourceQuads, destRef, addRow);
        await this.applyClear(sourceRef, removeRow, limits);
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
        await this.applyLoad(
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

  private async fetchGraphQuads(
    graphRef: GraphRef,
    limits?: ExecutionLimits,
  ): Promise<RdfQuad[]> {
    if (!graphRef) return [];
    const graph = graphRef.default
      ? defaultGraph()
      : graphRef.name
        ? sparqlTermToRdfTerm(graphRef.name)
        : null;
    if (graph === null && !graphRef.named && !graphRef.all) return [];
    const quads = await matchQuads(
      this.source,
      null,
      null,
      null,
      graph,
      limits,
    );
    return graph === null && graphRef.named
      ? quads.filter((q) => q.graph.termType !== "DefaultGraph")
      : quads;
  }

  private async applyClear(
    graphRef: GraphRef,
    remove: (item: RdfQuad) => unknown,
    limits?: ExecutionLimits,
  ): Promise<void> {
    for (const item of await this.fetchGraphQuads(graphRef, limits)) {
      remove(item);
    }
  }

  private addQuads(
    sourceQuads: RdfQuad[],
    destRef: GraphRef,
    add: (item: RdfQuad) => unknown,
  ): void {
    const destGraphTerm =
      !destRef || destRef.default
        ? defaultGraph()
        : destRef.name
          ? sparqlTermToRdfTerm(destRef.name)
          : defaultGraph();
    for (const q of sourceQuads) {
      add(quad(q.subject, q.predicate, q.object, destGraphTerm));
    }
  }

  private async applyLoad(
    op: LoadInput,
    add: (item: RdfQuad) => unknown,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<void> {
    const silent = Boolean(op.silent);
    let sourceIri = op.source;
    if (!sourceIri) return;

    // A relative LOAD source resolves against the request-level base (Fork
    // B, #117); the resolved document IRI is also the base for relative
    // IRIs inside the loaded document. Absolute sources pass through.
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(sourceIri);
    if (!hasScheme && baseIri) {
      sourceIri = new URL(sourceIri, baseIri).href;
    }

    try {
      let text = "";
      if (sourceIri.startsWith("http://") || sourceIri.startsWith("https://")) {
        const fetched = await fetchRemoteDocument(
          sourceIri,
          this.options.loadPolicy,
        );
        if (fetched.text === null) {
          if (silent) return;
          throw new Error(
            `LOAD failed with status ${fetched.status}: ${sourceIri}`,
          );
        }
        text = fetched.text;
      } else {
        let cleanPath = sourceIri.startsWith("file://")
          ? sourceIri.slice(7)
          : sourceIri;
        // Normalize the file-URL form a URL resolution can produce on
        // Windows (file:///C:/x) back to a readable drive path (C:/x).
        cleanPath = cleanPath.replace(/^\/([A-Za-z]:)/, "$1");
        const readTextFile = this.options.readTextFile ?? defaultReadTextFile;
        text = await readTextFile(cleanPath);
      }

      const isRemote = /^https?:/.test(sourceIri);
      let parsedQuads: RdfQuad[];
      try {
        parsedQuads = parseTurtleQuads(text, sourceIri);
      } catch (parseError) {
        // A remote body's text must not reach the caller via a parse error.
        if (!isRemote) throw parseError;
        throw new Error(`LOAD failed: not a valid RDF document: ${sourceIri}`);
      }
      const maxQuads = this.options.loadPolicy?.maxQuads ?? 10_000;
      if (isRemote && parsedQuads.length > maxQuads) {
        throw new Error("LOAD document exceeds the quad limit");
      }

      // LOAD's optional INTO clause is a plain IRI term (ast
      // LoadOperation.destination), not a GraphRef like the other update
      // operations. No destination means "merge the document's dataset
      // as-is".
      const intoGraph = op.destination
        ? sparqlTermToRdfTerm(op.destination)
        : undefined;

      if (intoGraph) {
        // SPARQL 1.2 Update: LOAD ... INTO GRAPH <g> is an error if named
        // graphs are encountered when parsing the RDF document.
        const hasNamedGraphs = parsedQuads.some(
          (q) => q.graph.termType !== "DefaultGraph",
        );
        if (hasNamedGraphs) {
          throw new Error(
            `LOAD INTO GRAPH failed: document contains named graphs: ${sourceIri}`,
          );
        }
      }

      // Blank node labels are scoped to a single document (RDF 1.1
      // Concepts 3.4): two documents may both use `_:b1`, and
      // dataset-merge must keep them distinct. Mint a fresh, never-reused
      // label per blank node per LOAD, so loaded documents never conflate
      // nodes (with each other or with INSERT template blank nodes).
      const bnodeMap = new Map<string, RdfBlankNode>();
      for (const q of parsedQuads) {
        const remapped = this.remapLoadBlankNodes(q, bnodeMap);
        // OpLoad(GS, documentIRI) = dataset-merge(GS, dataset(documentIRI)):
        // the document's dataset is merged as-is (graph labels preserved).
        // OpLoad(GS, documentIRI, iri) puts the document's default graph
        // into the named destination graph.
        add(
          intoGraph
            ? quad(
                remapped.subject,
                remapped.predicate,
                remapped.object,
                intoGraph,
              )
            : remapped,
        );
      }
    } catch (err) {
      // SILENT hides a document that fails, not a request that must stop.
      limits?.check();
      if (silent) return;
      throw err;
    }
  }

  /**
   * remapLoadBlankNodes rewrites one parsed quad so every blank node
   * carries a fresh label minted from the evaluator's monotonic counter.
   * Subject, object, and graph positions are remapped â€” including blank
   * nodes nested inside triple-term (Quad) objects â€” with a per-LOAD map
   * keeping one document's repeated label identical to itself.
   */
  private remapLoadBlankNodes(
    parsed: RdfQuad,
    bnodeMap: Map<string, RdfBlankNode>,
  ): RdfQuad {
    const map = (term: RdfTerm): RdfTerm => {
      if (term.termType === "BlankNode") {
        const existing = bnodeMap.get(term.value);
        if (existing !== undefined) return existing;
        const fresh = freshBlankNode();
        bnodeMap.set(term.value, fresh);
        return fresh;
      }
      if (term.termType === "Quad") {
        return quad(
          map(term.subject) as RdfQuadSubject,
          map(term.predicate) as RdfQuadPredicate,
          map(term.object) as RdfQuadObject,
        );
      }
      return term;
    };
    return quad(
      map(parsed.subject) as RdfQuadSubject,
      map(parsed.predicate) as RdfQuadPredicate,
      map(parsed.object) as RdfQuadObject,
      map(parsed.graph) as RdfQuadGraph,
    );
  }

  private sameGraphRef(a: GraphRef, b: GraphRef): boolean {
    if (a.default && b.default) {
      return true;
    }
    if (a.name && b.name) {
      return sameRdfTerm(
        sparqlTermToRdfTerm(a.name),
        sparqlTermToRdfTerm(b.name),
      );
    }
    return false;
  }

  /**
   * applyDeleteInsert handles INSERT WHERE, DELETE WHERE, and DELETE/INSERT
   * (sparqljs normalizes all three to "insertdelete", with empty insert or
   * delete arrays as appropriate). The WHERE clause is evaluated once, then
   * all deletions are applied, then all insertions, per SPARQL semantics.
   */
  private async applyDeleteInsert(
    operation: InsertDeleteOperation,
    add: (item: RdfQuad) => void,
    remove: (item: RdfQuad) => void,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<void> {
    const withGraph = operation.graph
      ? sparqlTermToRdfTerm(operation.graph)
      : null;

    let evaluator = this.bgpEvaluator;
    if (operation.using) {
      const usingObj = operation.using as unknown as {
        default?: SparqlTerm[];
        named?: SparqlTerm[];
      };
      const defaultTerms = usingObj.default ?? [];
      const namedTerms = usingObj.named ?? [];
      const dataset = await buildDatasetStore(
        this.source,
        defaultTerms.map((t) => sparqlTermToRdfTerm(t)),
        namedTerms.map((t) => sparqlTermToRdfTerm(t)),
        limits,
      );
      evaluator = this.bgpEvaluator.forStore(dataset);
    } else if (withGraph !== null) {
      const scopedStore = new GraphScopedStore(
        this.source,
        requireQuadGraph(withGraph),
      );
      evaluator = this.bgpEvaluator.forStore(scopedStore);
    }

    const bindings = await evaluator.evaluateBgp(
      operation.where ?? [],
      baseIri,
      limits,
    );

    for (const pattern of operation.delete ?? []) {
      limits?.check();
      await this.deleteMatches(pattern, bindings, remove, withGraph, limits);
    }
    limits?.check();
    const insertWork = templateWork(operation.insert ?? []);
    for (const binding of bindings) {
      limits?.countWork(insertWork);
      const bnodeMap = new Map<string, RdfBlankNode>();
      for (const pattern of operation.insert ?? []) {
        for (const item of this.instantiateInsertPattern(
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
   * applyDeleteWhere handles the DELETE WHERE shorthand, where the delete
   * template is also the WHERE pattern.
   */
  private async applyDeleteWhere(
    operation: InsertDeleteOperation,
    remove: (item: RdfQuad) => unknown,
    baseIri?: string,
    limits?: ExecutionLimits,
  ): Promise<void> {
    const wherePatterns = (operation.delete ?? []) as Pattern[];
    const bindings = await this.bgpEvaluator.evaluateBgp(
      wherePatterns,
      baseIri,
      limits,
    );
    for (const pattern of operation.delete ?? []) {
      limits?.check();
      await this.deleteMatches(pattern, bindings, remove, null, limits);
    }
  }

  /**
   * deleteMatches removes every quad matching the instantiated delete
   * templates across all solutions. The template's constants and wildcard
   * blank nodes are fixed for every solution, so each triple is scanned from
   * the store exactly once; the resulting candidates are indexed positionally
   * and probed in memory per solution. Unbound variables skip the triple;
   * blank nodes act as wildcards.
   *
   * Prior art: running one store scan per template and probing its indexed
   * candidates for every solution â€” instead of re-scanning per solution â€”
   * shares one access path across many evaluations, the multiple-query
   * optimization idea of Sellis.
   * @see {@link https://doi.org/10.1145/42201.42203 Sellis, "Multiple-Query Optimization," ACM TODS 13(1), 1988, pp. 23â€“52}
   */
  private async deleteMatches(
    pattern: Pattern,
    bindings: TermBinding[],
    remove: (item: RdfQuad) => unknown,
    withGraph: RdfTerm | null = null,
    limits?: ExecutionLimits,
  ): Promise<void> {
    if (bindings.length === 0) {
      return;
    }
    const graphName = pattern.type === "graph" ? pattern.name : null;
    // A variable graph name resolves per solution (`GRAPH ?g { ... }`); a
    // constant graph (or a non-GRAPH template) fixes the graph for every
    // solution and keeps the single store scan.
    const variableGraph = graphName?.termType === "Variable";
    const fixedGraph = !variableGraph
      ? graphName
        ? this.convertTerm(graphName, null)
        : (withGraph ?? defaultGraph())
      : null;
    for (const triple of templateTriples(pattern)) {
      const work = triplesWork([triple]);
      const scan = this.deleteScanPositions(triple);
      // A variable graph scans every graph and filters per solution below.
      const candidates = await matchQuads(
        this.source,
        scan.s,
        scan.p,
        scan.o,
        variableGraph ? null : fixedGraph,
        limits,
      );
      const index = buildQuadIndex(candidates);
      // Quads are removed at most once across all solutions: a second
      // removeQuad for the same quad is a store no-op that still costs an
      // index scan, and buffering duplicate deletes wastes transaction space.
      const removed = new CountedKeys(limits);
      for (const binding of bindings) {
        limits?.countWork(work);
        let graph: RdfTerm | null = fixedGraph;
        if (variableGraph) {
          const bound = binding[graphName!.value];
          if (!bound) {
            continue;
          }
          graph = bound;
        }
        const subject = this.resolveDeleteTerm(triple.subject, binding);
        const predicate = this.resolveDeleteTerm(
          simplePredicate(triple.predicate),
          binding,
        );
        const object = this.resolveDeleteTerm(triple.object, binding);
        if (
          subject.kind === "skip" ||
          predicate.kind === "skip" ||
          object.kind === "skip"
        ) {
          continue;
        }
        const matches = probeQuadIndex(
          index,
          candidates,
          subject.kind === "wildcard" ? null : subject.term,
          predicate.kind === "wildcard" ? null : predicate.term,
          object.kind === "wildcard" ? null : object.term,
          limits,
        );
        limits?.countWork(matches.length);
        for (const item of matches) {
          if (variableGraph && !sameRdfTerm(item.graph, graph!)) {
            continue;
          }
          const size = limits?.quadSize(item) ?? 0;
          if (removed.add(size, () => quadDedupKey(item))) {
            remove(item);
          }
        }
      }
    }
  }

  /**
   * deleteScanPositions resolves the store scan for a delete template triple:
   * constants scan for their term, wildcard blank nodes and variables are
   * left open. The scan is identical for every solution, so it runs once per
   * triple instead of once per solution per triple.
   */
  private deleteScanPositions(triple: Triple): {
    s: RdfTerm | null;
    p: RdfTerm | null;
    o: RdfTerm | null;
  } {
    const position = (term: SparqlTerm): RdfTerm | null => {
      if (term.termType === "Variable" || term.termType === "BlankNode") {
        return null;
      }
      return this.convertTerm(term, null);
    };
    return {
      s: position(triple.subject),
      p: position(simplePredicate(triple.predicate)),
      o: position(triple.object),
    };
  }

  /**
   * instantiateInsertPattern builds the quads to insert for one solution.
   * Unbound variables skip the triple; blank nodes are fresh per solution but
   * consistent across the templates of that solution.
   */
  private instantiateInsertPattern(
    pattern: Pattern,
    binding: TermBinding,
    bnodeMap: Map<string, RdfBlankNode>,
    withGraph: RdfTerm | null = null,
  ): RdfQuad[] {
    const graph =
      pattern.type === "graph"
        ? templateGraph(pattern.name, binding)
        : (withGraph ?? defaultGraph());
    if (graph === null) {
      return [];
    }
    const quads: RdfQuad[] = [];
    const rawTriples: Triple[] = templateTriples(pattern);
    for (const triple of expandReifiedTriples(rawTriples)) {
      const subject = this.resolveInsertTerm(triple.subject, binding, bnodeMap);
      const predicate = this.resolveInsertTerm(
        simplePredicate(triple.predicate),
        binding,
        bnodeMap,
      );
      const object = this.resolveInsertTerm(triple.object, binding, bnodeMap);
      if (
        subject.kind !== "value" ||
        predicate.kind !== "value" ||
        object.kind !== "value" ||
        !isTemplateTriple(subject.term, predicate.term, object.term)
      ) {
        continue;
      }
      quads.push(
        quad(
          subject.term as RdfQuadSubject,
          predicate.term as RdfQuadPredicate,
          object.term as RdfQuadObject,
          graph as RdfQuadGraph,
        ),
      );
    }
    return quads;
  }

  /**
   * resolveDeleteTerm resolves one template position for deletion. Variables
   * come from the binding (unbound skips the triple); blank nodes match any
   * term; constants resolve to their term.
   */
  private resolveDeleteTerm(
    term: SparqlTerm,
    binding: TermBinding,
  ): ResolvedTemplateTerm {
    if (term.termType === "Variable") {
      const bound = binding[term.value];
      if (!bound) {
        return { kind: "skip" };
      }
      return {
        kind: "value",
        term: bound,
      };
    }
    if (term.termType === "BlankNode") {
      return { kind: "wildcard" };
    }
    return { kind: "value", term: this.convertTerm(term, null) };
  }

  /**
   * resolveInsertTerm resolves one template position for insertion. Variables
   * come from the binding (unbound skips the triple); blank nodes mint a
   * fresh term per solution; constants resolve to their term.
   */
  private resolveInsertTerm(
    term: SparqlTerm,
    binding: TermBinding,
    bnodeMap: Map<string, RdfBlankNode>,
  ): ResolvedTemplateTerm {
    if (term.termType === "Variable") {
      const bound = binding[term.value];
      if (!bound) {
        return { kind: "skip" };
      }
      return {
        kind: "value",
        term: bound,
      };
    }
    if (term.termType === "BlankNode") {
      const existing = bnodeMap.get(term.value);
      if (existing !== undefined) {
        return { kind: "value", term: existing };
      }
      const fresh = freshBlankNode();
      bnodeMap.set(term.value, fresh);
      return { kind: "value", term: fresh };
    }
    if (term.termType === "Quad") {
      const s = this.resolveInsertTerm(term.subject, binding, bnodeMap);
      const p = this.resolveInsertTerm(term.predicate, binding, bnodeMap);
      const o = this.resolveInsertTerm(term.object, binding, bnodeMap);
      if (
        s.kind !== "value" ||
        p.kind !== "value" ||
        o.kind !== "value" ||
        !isTemplateTriple(s.term, p.term, o.term)
      ) {
        return { kind: "skip" };
      }
      return {
        kind: "value",
        term: quad(
          s.term as RdfQuadSubject,
          p.term as RdfQuadPredicate,
          o.term as RdfQuadObject,
        ),
      };
    }
    return { kind: "value", term: this.convertTerm(term, null) };
  }

  /**
   * patternQuads converts a BGP or named-graph quad template into RDF/JS
   * quads. bnodeMap mints fresh blank nodes for INSERT DATA templates; when
   * null, blank node labels are kept as written (DELETE DATA, where the
   * parser already rejects blank nodes).
   */
  private patternQuads(
    pattern: Pattern,
    bnodeMap: Map<string, RdfBlankNode> | null,
  ): RdfQuad[] {
    const rawTriples: Triple[] = templateTriples(pattern);
    const triples: Triple[] = expandReifiedTriples(rawTriples);
    if (pattern.type === "graph") {
      const graph = this.convertTerm(pattern.name, bnodeMap);
      return triples.map((item) => this.convertTriple(item, graph, bnodeMap));
    }
    return triples.map((item) =>
      this.convertTriple(item, defaultGraph(), bnodeMap),
    );
  }

  /**
   * convertTriple converts one template triple into an RDF/JS quad.
   */
  private convertTriple(
    triple: Triple,
    graph: RdfTerm,
    bnodeMap: Map<string, RdfBlankNode> | null,
  ): RdfQuad {
    return quad(
      this.convertTerm(triple.subject, bnodeMap) as RdfQuadSubject,
      this.convertTerm(
        simplePredicate(triple.predicate),
        bnodeMap,
      ) as RdfQuadPredicate,
      this.convertTerm(triple.object, bnodeMap) as RdfQuadObject,
      graph as RdfQuadGraph,
    );
  }

  /**
   * convertTerm maps a constant template term to an RDF/JS term. Update
   * templates cannot contain variables; anything else is a parse error
   * upstream.
   */
  private convertTerm(
    term: SparqlTerm,
    bnodeMap: Map<string, RdfBlankNode> | null,
  ): RdfTerm {
    if (term.termType === "BlankNode") {
      if (bnodeMap === null) {
        return blankNode(term.value);
      }
      const existing = bnodeMap.get(term.value);
      if (existing !== undefined) {
        return existing;
      }
      const fresh = freshBlankNode();
      bnodeMap.set(term.value, fresh);
      return fresh;
    }
    if (term.termType === "Quad") {
      return quad(
        this.convertTerm(term.subject, bnodeMap) as RdfQuadSubject,
        this.convertTerm(term.predicate, bnodeMap) as RdfQuadPredicate,
        this.convertTerm(term.object, bnodeMap) as RdfQuadObject,
      );
    }
    // Constants resolve through the shared term conversion; only the blank
    // node handling is update-specific (fresh labels per execution).
    return sparqlTermToRdfTerm(term);
  }
}
