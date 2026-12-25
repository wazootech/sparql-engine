import type { QueryPlan } from "@/planner/query-plan.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { RequestBudget } from "@/evaluator/request-budget.ts";
import { SolutionBlankNodes } from "@/evaluator/solution-blank-nodes.ts";
import {
  KEY_BYTES,
  KEY_WORK,
  numberWork,
  outputBytes,
  PATTERN_WORK,
  quadSize,
  quadTextBytes,
  readingWork,
  rowBytes,
  rowSize,
  SCAN_WORK,
  SCANNED_QUAD_BYTES,
  TERM_BYTES,
  termSize,
} from "@/evaluator/term-size.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";

/**
 * MAX_SUBJECT_READS is the most reads for a single subject that one request
 * makes (see KnownSubjects). On D1 each is at least one query, and a Worker may
 * send 10,000 for all it does.
 */
const MAX_SUBJECT_READS = 2000;

/**
 * ExecutionLimits counts what one request does and stops it at its limits. One
 * instance is shared by everything the request evaluates, nested groups,
 * subqueries and EXISTS included, so a limit covers the whole request. It also
 * keeps the request's BNODE(str) nodes, which must not outlive it.
 *
 * Operators count what they build before they keep it, and the work they do
 * besides, at which they look at the clock.
 */
export class ExecutionLimits extends RequestBudget {
  /** plan collects scans only during explain requests. */
  plan?: QueryPlan;
  /** planOnly skips final joins when one basic block is the entire WHERE. */
  planOnly?: boolean;
  /** storeReads is how many times the request asked a store for quads. */
  public storeReads = 0;
  /** quadsRead is how many quads the stores gave. */
  public quadsRead = 0;
  /** blankNodes holds the BNODE(str) nodes of each solution of the request. */
  public readonly blankNodes = new SolutionBlankNodes();

  private subjectReads = 0;

  /**
   * takeSubjectReads allows a pattern to be read once for each of so many
   * subjects, or refuses when the request has made too many such reads.
   */
  public takeSubjectReads(count: number): boolean {
    if (this.subjectReads + count > MAX_SUBJECT_READS) {
      return false;
    }
    this.subjectReads += count;
    return true;
  }

  /** countRow records one solution that an operator built. */
  public countRow(row: TermBinding): void {
    this.countRows(1);
    this.countCopy(row);
  }

  /** countCopy records another object for a row that counted already. */
  public countCopy(row: TermBinding): void {
    if (this.measures) {
      this.countBytes(rowBytes(Object.keys(row).length));
    }
  }

  /** termSize returns the size of a term, or 0 when sizes do not count. */
  public termSize(term: RdfTerm | null): number {
    return this.measures && term !== null ? termSize(term) : 0;
  }

  /** quadSize returns the size of a quad, or 0 when sizes do not count. */
  public quadSize(quad: RdfQuad): number {
    return this.measures ? quadSize(quad) : 0;
  }

  /** rowSize returns the size of a row, or 0 when sizes do not count. */
  public rowSize(row: TermBinding): number {
    return this.measures ? rowSize(row) : 0;
  }

  /** readingWork returns the work of reading a term, 0 without maxRows. */
  public readingWork(term: RdfTerm | undefined): number {
    return this.measures && term !== undefined ? readingWork(term) : 0;
  }

  /** countReading records the work of reading a term once. */
  public countReading(term: RdfTerm | undefined): void {
    this.countWork(1 + this.readingWork(term));
  }

  /** countSum records adding up numbers; a sum is as long as the longest. */
  public countSum(numbers: RdfTerm[]): void {
    let longest = 0;
    for (const term of numbers) {
      longest = Math.max(longest, term.value.length);
      this.countWork(1 + numberWork(longest));
    }
  }

  /** countComparisons records comparing a row with others. */
  public countComparisons(row: TermBinding, others: number): void {
    if (others === 0) {
      this.countWork(1);
      return;
    }
    const size = this.rowSize(row);
    this.countWork(1 + size / 16 + others * (1 + size / 256));
  }

  /** countKey records a key that is about to be kept, of terms of that size. */
  public countKey(size: number): void {
    this.countBytes(KEY_BYTES + 2 * size);
    this.countWork(KEY_WORK + size / 16);
  }

  /** dropKey takes back the bytes of a key that was there already. */
  public dropKey(size: number): void {
    this.countBytes(-(KEY_BYTES + 2 * size));
  }

  /** countOutput records a row of a result. */
  public countOutput(row: TermBinding): void {
    if (this.measures) {
      const bytes = outputBytes(row);
      this.countBytes(bytes);
      this.countWork(bytes / 64);
    }
  }

  /** countPattern records starting a pattern of EXISTS for a solution. */
  public countPattern(): void {
    this.countWork(PATTERN_WORK);
  }

  /** countScan records asking a store for quads, and looks at the clock. */
  public countScan(): void {
    this.storeReads++;
    this.countWork(SCAN_WORK);
    this.check();
  }

  /** countIndexRead records quads that a MemoryStore gave at once. */
  public countIndexRead(quads: number): void {
    this.storeReads++;
    this.quadsRead += quads;
    this.countBytes(16 * quads);
  }

  /** countChange records a quad that an update adds or deletes. */
  public countChange(quad: RdfQuad, bytes: number): void {
    this.countRows(1);
    this.countBytes(bytes);
    this.countKey(this.quadSize(quad));
  }

  /**
   * countScannedQuad records a quad that a store built for this request. The
   * store can take long to give each one, so this looks at the clock too.
   */
  public countScannedQuad(quad: RdfQuad): void {
    this.quadsRead++;
    if (this.measures) {
      this.countBytes(SCANNED_QUAD_BYTES + quadTextBytes(quad));
    }
    this.countWork(1);
    this.check();
  }

  /** countTerm records a term that is kept, with the text built for it. */
  public countTerm(term: RdfTerm, built: number): void {
    if (this.measures) {
      this.countBytes(TERM_BYTES + 2 * Math.min(built, termSize(term)));
    }
  }
}
