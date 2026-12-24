import type { RdfQuad, RdfSource, RdfStore } from "@/parser/rdf-terms.ts";
import type { UpdateOperation, UpdateQuery } from "@/parser/sparql-parser.ts";
import type { WazooSparqlTransaction } from "@/wazoo-sparql-engine.ts";
import type { LoadPolicy } from "@/evaluator/load-policy.ts";
import {
  BgpEvaluator,
  type BgpEvaluatorOptions,
} from "@/evaluator/bgp-evaluator.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  MemoryTransaction,
  writableMemoryStore,
} from "@/store/memory-transaction.ts";
import { PendingChangesStore } from "@/store/pending-changes-store.ts";
import {
  type UpdateState,
  applyOperation,
} from "@/evaluator/apply-operation.ts";
import { rejectTripleTermSubjects } from "@/evaluator/triple-term-subjects.ts";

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

// See docs/05-testing.md for the Comunica version.
/**
 * UpdateEvaluator executes SPARQL 1.1 Update operations against an RDFJS
 * store. It supports INSERT DATA and DELETE DATA (including named graph
 * templates and composite updates), plus the WHERE forms — INSERT WHERE,
 * DELETE WHERE, and DELETE/INSERT — whose patterns are evaluated with the
 * BgpEvaluator and whose templates are instantiated per solution.
 *
 * Template semantics follow SPARQL 1.1 Update: variables in templates bind to
 * the WHERE solution (an unbound variable skips that triple), blank nodes in
 * INSERT templates are fresh per solution, and blank nodes in DELETE
 * templates match any term. (Comunica rejects DELETE-template blank nodes at
 * parse time, so that last behavior is spec-driven rather than parity-tested.)
 */
export class UpdateEvaluator {
  private readonly state: UpdateState;

  /**
   * The operations read from `source`. It is the store itself, except while one
   * transaction holds the changes of several operations.
   */
  public constructor(
    private readonly options: UpdateEvaluatorOptions,
    source: RdfSource<RdfQuad> = options.store,
  ) {
    this.state = {
      source,
      options: this.options,
      bgpEvaluator: new BgpEvaluator(source, options),
    };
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
    rejectTripleTermSubjects(ast.updates);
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
        await applyOperation(
          this.state,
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
      await applyOperation(
        evaluator.state,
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
}
