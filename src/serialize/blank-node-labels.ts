import type { RdfBaseQuad, RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { escapeBlankNodeLabel } from "@/serialize/turtle-escape.ts";

/** BlankNodeLabels maps each blank node label of a document to the label written for it. */
export type BlankNodeLabels = Map<string, string>;

/**
 * blankNodeLabels picks the label each blank node of one document is written
 * with. A label the grammar already allows keeps its spelling, so writing a
 * parsed document again gives the same text. Any other label is escaped, and
 * gets a numeric suffix when its escaped form is already taken, so two distinct
 * blank nodes never share a written label.
 */
export function blankNodeLabels(quads: RdfQuad[]): BlankNodeLabels {
  const labels = new Set<string>();
  for (const quad of quads) {
    collectQuadLabels(quad, labels);
  }
  const written: BlankNodeLabels = new Map();
  const taken = new Set<string>();
  for (const label of labels) {
    if (escapeBlankNodeLabel(label) === label) {
      written.set(label, label);
      taken.add(label);
    }
  }
  for (const label of labels) {
    if (written.has(label)) continue;
    const escaped = escapeBlankNodeLabel(label);
    let candidate = escaped;
    for (let suffix = 1; taken.has(candidate); suffix++) {
      candidate = `${escaped}_${suffix}`;
    }
    written.set(label, candidate);
    taken.add(candidate);
  }
  return written;
}

// Adds the label of every blank node in a quad, triple terms included.
function collectQuadLabels(quad: RdfBaseQuad, labels: Set<string>): void {
  collectLabels(quad.subject, labels);
  collectLabels(quad.object, labels);
  collectLabels(quad.graph, labels);
}

// Adds the label of a blank node, or of every blank node in a triple term.
function collectLabels(term: RdfTerm, labels: Set<string>): void {
  if (term.termType === "BlankNode") {
    labels.add(term.value);
  } else if (term.termType === "Quad") {
    collectQuadLabels(term, labels);
  }
}
