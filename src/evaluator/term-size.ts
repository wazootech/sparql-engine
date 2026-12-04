import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { NUMERIC_DATATYPES } from "@/term/numeric.ts";

/*
 * The bytes below are what the objects take in a 64-bit JavaScript engine,
 * measured and rounded up.
 */

/** TERM_BYTES is the size of a term object without its text. */
export const TERM_BYTES = 160;

/** KEY_BYTES is the size of an entry in a map or a set without its text. */
export const KEY_BYTES = 130;

/** PAIR_BYTES is the size of two terms that a path connects. */
export const PAIR_BYTES = 48;

/** SOLUTION_BYTES is the size of a solution's place in the SELECT pipeline. */
export const SOLUTION_BYTES = 48;

/** QUAD_BYTES is the size of a quad without its terms. */
export const QUAD_BYTES = 200;

/** SCANNED_QUAD_BYTES is the size of a quad and its terms without their text. */
export const SCANNED_QUAD_BYTES = 400;

/** STORED_QUAD_BYTES is the size of a quad's entries in a MemoryStore. */
export const STORED_QUAD_BYTES = 700;

/** SCAN_WORK is the work of asking a store for quads, however many it has. */
export const SCAN_WORK = 200;

/** READ_WORK is the work of comparing a stored quad with a pattern. */
export const READ_WORK = 4;

/** KEY_WORK is the work of building a key and looking for it. */
export const KEY_WORK = 64;

/** PATTERN_WORK is the work of starting a pattern of EXISTS for a solution. */
export const PATTERN_WORK = 32;

/** rowBytes returns the size of a row with that many variables. */
export function rowBytes(variables: number): number {
  // A wide object takes more for each property than a narrow one.
  return variables < 16 ? 56 + 12 * variables : 64 * variables;
}

/** outputBytes returns the size of a row in a result, with its text. */
export function outputBytes(row: TermBinding): number {
  let bytes = 64;
  for (const name of Object.keys(row)) {
    const term: RdfTerm | undefined = row[name];
    if (term !== undefined) {
      bytes += 96 + termBytes(term);
    }
  }
  return bytes;
}

/** LONG_NUMBER is how many digits a number has before its length matters. */
const LONG_NUMBER = 64;

/** NESTED_TRIPLE_SIZE is the size of a triple term without its parts. */
export const NESTED_TRIPLE_SIZE = 400;

/**
 * termSize returns the size of a term written out in full, in characters: its
 * text, and for a triple term that of every part.
 */
export function termSize(term: RdfTerm): number {
  if (term.termType === "Quad") {
    return (
      NESTED_TRIPLE_SIZE +
      termSize(term.subject) +
      termSize(term.predicate) +
      termSize(term.object)
    );
  }
  if (term.termType === "Literal") {
    return (
      term.value.length +
      (term.language ?? "").length +
      (term.datatype?.value ?? "").length
    );
  }
  return term.value.length;
}

/** SHORT_TEXT is how long a text is before its characters' width matters. */
const SHORT_TEXT = 32;

/** WIDE_CHARACTER is a character that makes every one in its text two bytes. */
const WIDE_CHARACTER = /[\u0100-\uffff]/;

/** textBytes returns the memory that a text takes. */
function textBytes(text: string): number {
  return text.length > SHORT_TEXT && WIDE_CHARACTER.test(text)
    ? 2 * text.length
    : text.length;
}

/** termBytes returns the memory that the text of a term takes, in full. */
function termBytes(term: RdfTerm): number {
  if (term.termType === "Quad") {
    return (
      NESTED_TRIPLE_SIZE +
      termBytes(term.subject) +
      termBytes(term.predicate) +
      termBytes(term.object)
    );
  }
  return termSize(term) - term.value.length + textBytes(term.value);
}

/** quadTextBytes returns the memory that the text of a quad takes. */
export function quadTextBytes(quad: RdfQuad): number {
  return (
    termBytes(quad.subject) +
    termBytes(quad.predicate) +
    termBytes(quad.object) +
    termBytes(quad.graph)
  );
}

/** quadSize returns the size of a quad's terms, as termSize does for one. */
export function quadSize(quad: RdfQuad): number {
  return (
    termSize(quad.subject) +
    termSize(quad.predicate) +
    termSize(quad.object) +
    termSize(quad.graph)
  );
}

/** readingWork returns the units of work that reading a term once takes. */
export function readingWork(term: RdfTerm): number {
  const size = termSize(term);
  if (
    term.termType === "Literal" &&
    term.value.length > LONG_NUMBER &&
    NUMERIC_DATATYPES.has(term.datatype?.value ?? "")
  ) {
    return numberWork(term.value.length);
  }
  return size / 16;
}

/** numberWork returns the work of reading a number with that many digits. */
export function numberWork(digits: number): number {
  // Reading and writing a long number takes more than linear time.
  return digits > LONG_NUMBER ? (digits * digits) / 256 : 1;
}

/** rowSize returns the size of a row's terms, with something for each. */
export function rowSize(row: TermBinding): number {
  let size = 0;
  for (const name of Object.keys(row)) {
    const term: RdfTerm | undefined = row[name];
    if (term !== undefined) {
      size += 64 + termSize(term);
    }
  }
  return size;
}
