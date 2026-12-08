import { Store as OxigraphStore } from "oxigraph";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import type { ExpressionCase } from "./expression-arbitrary.ts";
import { canonicalTerm } from "./expression-normalize.ts";
import type { ResultTerm } from "./expression-normalize.ts";
import { renderQuery } from "./expression-query.ts";

/** EngineRows maps each row number ?i to its canonical ?x, or holds an error. */
export type EngineRows = Map<string, string> | { error: string };

/** EngineComparison is both engines' answers to one generated case. */
export interface EngineComparison {
  query: string;
  wazoo: EngineRows;
  oxigraph: EngineRows;
  agree: boolean;
}

/** SparqlJsonTerm is a term in sparql-engine's SPARQL JSON results. */
interface SparqlJsonTerm {
  type: string;
  value: unknown;
  datatype?: string;
  "xml:lang"?: string;
}

/** OxigraphSolution is the part of an Oxigraph SELECT solution read here. */
interface OxigraphSolution {
  get(name: string): ResultTerm | undefined;
}

const engine = new WazooSparqlEngine({ store: new MemoryStore() });
const oxigraph = new OxigraphStore();

function fromJson(term: SparqlJsonTerm | undefined): ResultTerm | undefined {
  if (term === undefined) {
    return undefined;
  }
  const kinds: Record<string, ResultTerm["termType"]> = {
    uri: "NamedNode",
    bnode: "BlankNode",
  };
  return {
    termType: kinds[term.type] ?? "Literal",
    value: String(term.value),
    datatype: term.datatype,
    language: term["xml:lang"],
  };
}

function fromOxigraph(term: ResultTerm | undefined): ResultTerm | undefined {
  if (term === undefined) {
    return undefined;
  }
  const datatype =
    (term.datatype as { value?: string } | string | undefined) ?? undefined;
  return {
    termType: term.termType,
    value: term.value,
    datatype: typeof datatype === "string" ? datatype : datatype?.value,
    language: term.language,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runWazoo(query: string): Promise<EngineRows> {
  try {
    const result = await engine.execute({ query });
    if (result.kind !== "select") {
      return { error: `unexpected ${result.kind}` };
    }
    const rows = new Map<string, string>();
    for (const binding of result.data.results.bindings) {
      const row = binding as Record<string, SparqlJsonTerm | undefined>;
      rows.set(String(row.i?.value), canonicalTerm(fromJson(row.x)));
    }
    return rows;
  } catch (error) {
    return { error: message(error) };
  }
}

function runOxigraph(query: string): EngineRows {
  try {
    const solutions = oxigraph.query(query) as unknown as OxigraphSolution[];
    const rows = new Map<string, string>();
    for (const solution of solutions) {
      rows.set(
        String(solution.get("i")?.value),
        canonicalTerm(fromOxigraph(solution.get("x"))),
      );
    }
    return rows;
  } catch (error) {
    return { error: message(error) };
  }
}

function rowsAgree(wazoo: EngineRows, other: EngineRows): boolean {
  if (!(wazoo instanceof Map) || !(other instanceof Map)) {
    return !(wazoo instanceof Map) && !(other instanceof Map);
  }
  if (wazoo.size !== other.size) {
    return false;
  }
  for (const [row, value] of wazoo) {
    const expected = other.get(row);
    if (expected === undefined || value !== expected) {
      return false;
    }
  }
  return true;
}

/** compareEngines runs one case on both engines and compares the rows. */
export async function compareEngines(
  generated: ExpressionCase,
): Promise<EngineComparison> {
  const query = renderQuery(generated);
  const wazoo = await runWazoo(query);
  const other = runOxigraph(query);
  return { query, wazoo, oxigraph: other, agree: rowsAgree(wazoo, other) };
}

/** describeRows prints rows for a failure message. */
export function describeRows(rows: EngineRows): string {
  if (!(rows instanceof Map)) {
    return `error: ${rows.error}`;
  }
  return (
    [...rows]
      .map(([row, value]) => `${row}: ${value}`)
      .sort()
      .join(", ") || "(no rows)"
  );
}
