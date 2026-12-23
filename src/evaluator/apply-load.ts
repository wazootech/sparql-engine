import type { RdfBlankNode, RdfQuad } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";
import { fetchRemoteDocument } from "@/evaluator/load-remote.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { defaultReadTextFile } from "@/evaluator/read-text-file.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import type { UpdateState } from "@/evaluator/apply-operation.ts";
import { remapLoadBlankNodes } from "@/evaluator/remap-load-blank-nodes.ts";

const { quad } = DataFactory;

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

/** applyLoad parses and inserts a LOAD document under the configured policy. */
export async function applyLoad(
  state: UpdateState,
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
        state.options.loadPolicy,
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
      const readTextFile = state.options.readTextFile ?? defaultReadTextFile;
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
    const maxQuads = state.options.loadPolicy?.maxQuads ?? 10_000;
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
      const remapped = remapLoadBlankNodes(q, bnodeMap);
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
