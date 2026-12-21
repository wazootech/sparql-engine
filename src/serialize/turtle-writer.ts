import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { blankNodeLabels } from "@/serialize/blank-node-labels.ts";
import { escapeIri } from "@/serialize/turtle-escape.ts";
import { checkPrefixName } from "@/serialize/turtle-names.ts";
import { term as writeTerm } from "@/serialize/turtle-term.ts";

/**
 * TurtleFormat selects the serialization dialect:
 *
 * - `"turtle"`  — Turtle, upgraded to TriG graph blocks when any quad carries
 *   a named graph (the parser's grammar is TriG-based, so this round-trips
 *   losslessly). A prefix map compacts IRIs that share a registered namespace.
 * - `"trig"` — explicit TriG with blocks for named graphs.
 * - `"n3"` — the Turtle subset of N3 for an RDF 1.1 graph.
 * - `"n-quads"` — one quad per line, graph label included.
 * - `"n-triples"` — one triple per line; named graphs are rejected because
 *   RDF 1.1 N-Triples cannot express them (lossless over lenient).
 */
export type TurtleFormat = "turtle" | "trig" | "n3" | "n-quads" | "n-triples";

/** TermWriter writes one term of the document being serialized. */
type TermWriter = (t: RdfTerm, prefixes?: Record<string, string>) => string;

/** TurtleWriterOptions configures serializeTurtle. */
export interface TurtleWriterOptions {
  /** Serialization dialect; defaults to `"turtle"`. */
  format?: TurtleFormat;

  /** Namespace prefixes: `{ prefix: namespace }`, emitted as `@prefix` lines. */
  prefixes?: Record<string, string>;
}

/**
 * serializeTurtle serializes RDF/JS quads into a Turtle-family document.
 *
 * It is the writer counterpart to `parseTurtleQuads`: the two round-trip
 * losslessly over Turtle, TriG, N-Quads, and N-Triples, including RDF 1.2
 * triple terms (`<<( s p o )>>`), directional language literals
 * (`"v"@en--ltr`), and named graphs. Output preserves input order and groups
 * statements by subject and predicate (`,` and `;` shorthand) in Turtle mode.
 *
 * @param quads   quads to serialize
 * @param options format and prefix configuration
 * @returns the serialized document (trailing newline, empty string for no quads)
 */
export function serializeTurtle(
  quads: RdfQuad[],
  options: TurtleWriterOptions = {},
): string {
  const { format = "turtle" } = options;
  if (!["turtle", "trig", "n3", "n-quads", "n-triples"].includes(format)) {
    throw new RangeError(`Unsupported RDF format: ${String(format)}`);
  }

  if (quads.length === 0) {
    return "";
  }
  const labels = blankNodeLabels(quads);
  const term: TermWriter = (t, prefixes = {}) => writeTerm(t, labels, prefixes);

  if (format === "n-quads" || format === "n-triples") {
    return quads
      .map(({ subject, predicate, object, graph }) => {
        const triple = `${term(subject)} ${term(predicate)} ${term(object)}`;
        if (graph.termType === "DefaultGraph") return triple + " .\n";
        if (format === "n-triples") {
          throw new Error(
            "N-Triples cannot serialize quads with a named graph " +
              `(${term(graph)}); use Turtle or N-Quads for graph data.`,
          );
        }
        return `${triple} ${term(graph)} .\n`;
      })
      .join("");
  }

  if (format === "n3") {
    for (const { subject, object, graph } of quads) {
      if (graph.termType !== "DefaultGraph") {
        throw new Error(
          "N3 cannot serialize a named graph. Use TriG or N-Quads.",
        );
      }
      if (
        subject.termType === "Quad" ||
        object.termType === "Quad" ||
        (object.termType === "Literal" && object.direction)
      ) {
        throw new Error(
          "N3 cannot serialize RDF 1.2 triple terms or directional literals.",
        );
      }
    }
  }

  const prefixes = options.prefixes ?? {};
  const lines = Object.entries(prefixes).map(([prefix, iri]) => {
    checkPrefixName(prefix);
    return `@prefix ${prefix}: <${escapeIri(iri)}> .`;
  });

  const defaultGraph: RdfQuad[] = [];
  const byGraph = new Map<string, RdfQuad[]>();
  for (const q of quads) {
    if (q.graph.termType === "DefaultGraph") {
      defaultGraph.push(q);
    } else {
      const key = term(q.graph);
      const bucket = byGraph.get(key);
      if (bucket) {
        bucket.push(q);
      } else {
        byGraph.set(key, [q]);
      }
    }
  }

  // One push per line: spreading a large graph's lines into one call
  // overflows the call stack on Node.js.
  for (const line of statementLines(defaultGraph, prefixes, term)) {
    lines.push(line);
  }
  for (const [graphKey, graphQuads] of byGraph) {
    lines.push(`${graphKey} {`);
    for (const line of statementLines(graphQuads, prefixes, term)) {
      lines.push(`  ${line}`);
    }
    lines.push("}");
  }

  return lines.filter((line) => line.length > 0).join("\n") + "\n";
}

/**
 * statementLines renders quads grouped by subject, with `;` between predicate
 * groups and `,` between objects of the same predicate.
 */
function statementLines(
  quads: RdfQuad[],
  prefixes: Record<string, string>,
  term: TermWriter,
): string[] {
  const bySubject = groupByTerm(quads, (quad) => term(quad.subject, prefixes));
  const lines: string[] = [];
  for (const [subjectKey, subjectQuads] of bySubject) {
    const byPredicate = groupByTerm(subjectQuads, (quad) =>
      term(quad.predicate, prefixes),
    );
    const predicateGroups: string[] = [];
    for (const [predicateKey, predicateQuads] of byPredicate) {
      predicateGroups.push(
        predicateKey +
          " " +
          predicateQuads.map((q) => term(q.object, prefixes)).join(", "),
      );
    }
    lines.push(subjectKey + " " + predicateGroups.join(" ;\n  ") + " .");
  }
  return lines;
}

function groupByTerm(quads: RdfQuad[], keyFor: (quad: RdfQuad) => string) {
  const groups = new Map<string, RdfQuad[]>();
  for (const quad of quads) {
    const key = keyFor(quad);
    const group = groups.get(key);
    if (group) group.push(quad);
    else groups.set(key, [quad]);
  }
  return groups;
}
