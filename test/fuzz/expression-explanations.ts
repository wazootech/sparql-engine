import { Store as OxigraphStore } from "oxigraph";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import type { ExpressionCase, ExpressionNode } from "./expression-arbitrary.ts";
import { renderExpression, renderQuery } from "./expression-query.ts";

/**
 * Explanations for disagreements that a static exclusion cannot spot, because
 * they depend on intermediate values. Each is checked only after the engines
 * disagree, by evaluating subexpressions with sparql-engine.
 */

/** DisagreementExplanation is a known cause, checked against one case. */
export interface DisagreementExplanation {
  reason: string;
  explains(generated: ExpressionCase): Promise<boolean>;
}

/** OperandTerm is one operand value in sparql-engine's JSON results. */
interface OperandTerm {
  value: unknown;
  datatype?: string;
}

const XSD = "http://www.w3.org/2001/XMLSchema#";
const engine = new WazooSparqlEngine({ store: new MemoryStore() });
const oxigraph = new OxigraphStore();

/** OperandRow holds a node's operands ?a and ?d in one solution. */
type OperandRow = Record<string, OperandTerm | undefined>;

/** OxigraphSolution is the part of an Oxigraph SELECT solution read here. */
interface OxigraphSolution {
  get(
    name: string,
  ): { value: string; datatype?: { value: string } } | undefined;
}

/** EngineName names the engine that evaluates operands for an explanation. */
type EngineName = "sparql-engine" | "oxigraph";

/** evaluateRows runs an operand query on one engine. */
async function evaluateRows(
  query: string,
  name: EngineName,
): Promise<OperandRow[]> {
  if (name === "oxigraph") {
    const solutions = oxigraph.query(query) as unknown as OxigraphSolution[];
    return solutions.map((solution) => {
      const row: OperandRow = {};
      for (const variable of ["a", "d"]) {
        const term = solution.get(variable);
        row[variable] = term && {
          value: term.value,
          datatype: term.datatype?.value,
        };
      }
      return row;
    });
  }
  const result = await engine.execute({ query });
  return result.kind === "select"
    ? (result.data.results.bindings as OperandRow[])
    : [];
}

/** nodesWith lists the nodes of a tree whose operator is in ops. */
function nodesWith(node: ExpressionNode, ops: string[]): ExpressionNode[] {
  const nested = node.args.flatMap((arg) => nodesWith(arg, ops));
  return ops.includes(node.op) ? [node, ...nested] : nested;
}

/**
 * operandRows evaluates a node's first two operands, ?a and ?d, per row; a
 * node with one operand binds it to both.
 */
async function operandRows(
  generated: ExpressionCase,
  node: ExpressionNode,
  name: EngineName,
) {
  const [dividend, divisor = dividend] = node.args.map(renderExpression);
  const query = renderQuery({ ...generated, form: "bind" }).replace(
    /BIND\(.*\) }$/,
    `BIND(${dividend} AS ?a) BIND(${divisor} AS ?d) }`,
  );
  return evaluateRows(query.replace("?i ?x", "?a ?d"), name);
}

const exactNumeric = (term: OperandTerm | undefined) =>
  term?.datatype === `${XSD}integer` ||
  term?.datatype === `${XSD}decimal` ||
  term?.datatype === `${XSD}int`;

/**
 * someOperands is true when some row of some node with one of ops has
 * operands that pass the test.
 */
async function someOperands(
  generated: ExpressionCase,
  ops: string[],
  test: (
    left: OperandTerm | undefined,
    right: OperandTerm | undefined,
  ) => boolean,
  name: EngineName = "sparql-engine",
): Promise<boolean> {
  const root: ExpressionNode = {
    op: "root",
    kind: "boolean",
    args: [generated.expression],
  };
  for (const node of nodesWith(root, ops)) {
    for (const row of await operandRows(generated, node, name)) {
      if (test(row.a, row.d)) {
        return true;
      }
    }
  }
  return false;
}

/** ANY_NODE matches every operator, so each subexpression is evaluated. */
const ANY_NODE = [
  "root",
  "+",
  "-",
  "*",
  "/",
  "neg",
  "ABS",
  "ROUND",
  "CEIL",
  "FLOOR",
  "IF",
  "COALESCE",
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "sameTerm",
  "STR",
  "ISNUMERIC",
];

/**
 * outsideOxigraphDecimal is true for an xsd:decimal that Oxigraph cannot hold:
 * it keeps 18 fractional digits in a 128-bit integer, so at most about
 * 1.7 * 10^20 in magnitude.
 */
function outsideOxigraphDecimal(term: OperandTerm | undefined): boolean {
  if (term?.datatype !== `${XSD}decimal`) {
    return false;
  }
  const text = String(term.value).replace(/^-/, "");
  const [whole = "", fraction = ""] = text.split(".");
  return fraction.length > 18 || whole.length > 20;
}

const FLOATING = new Set([`${XSD}double`, `${XSD}float`]);

/** longDecimal is true for an xsd:decimal with more than 15 significant digits. */
function longDecimal(term: OperandTerm | undefined): boolean {
  const digits = String(term?.value).replace(/[-.]/g, "").replace(/^0+/, "");
  return term?.datatype === `${XSD}decimal` && digits.length > 15;
}

/** promotesLongDecimal is true when a long decimal meets a double or float. */
function promotesLongDecimal(
  left: OperandTerm | undefined,
  right: OperandTerm | undefined,
): boolean {
  return (
    (longDecimal(left) && FLOATING.has(right?.datatype ?? "")) ||
    (longDecimal(right) && FLOATING.has(left?.datatype ?? ""))
  );
}

const isNaN = (term: OperandTerm | undefined) => term?.value === "NaN";
const isNegativeZero = (term: OperandTerm | undefined) =>
  term !== undefined &&
  term.datatype !== `${XSD}decimal` &&
  Object.is(Number(term.value), -0);

/**
 * oxigraphDropsQuotient is true when Oxigraph binds both operands of a
 * division to exact numbers, the divisor nonzero, yet leaves the quotient
 * unbound.
 */
async function oxigraphDropsQuotient(
  generated: ExpressionCase,
): Promise<boolean> {
  for (const division of nodesWith(generated.expression, ["/"])) {
    const operands = await operandRows(generated, division, "oxigraph");
    const quotients = await operandRows(
      generated,
      { ...division, op: "root", args: [division] },
      "oxigraph",
    );
    const dropped = operands.some(
      (row, index) =>
        exactNumeric(row.a) &&
        exactNumeric(row.d) &&
        Number(row.d?.value) !== 0 &&
        quotients[index]?.a === undefined,
    );
    if (dropped) {
      return true;
    }
  }
  return false;
}

/** DISAGREEMENT_EXPLANATIONS lists the value-dependent known differences. */
export const DISAGREEMENT_EXPLANATIONS: DisagreementExplanation[] = [
  {
    reason:
      "decimal to double promotion: Oxigraph divides its 128-bit integer by 10^18, " +
      "rounding twice, while sparql-engine parses the digits and rounds once " +
      "(-12.345679012345679012 becomes -12.34567901234568 there, -12.345679012345679 here)",
    explains: (generated) =>
      someOperands(
        generated,
        ["+", "-", "*", "/", "=", "!=", "<", "<=", ">", ">="],
        promotesLongDecimal,
      ),
  },
  {
    reason:
      "a computed negative zero loses its sign, so 1 / (0e0 * -1) is INF (wazootech/sparql-engine#346); " +
      "checked by evaluating subexpressions in Oxigraph",
    explains: (generated) =>
      someOperands(
        generated,
        ANY_NODE,
        (left, right) => isNegativeZero(left) || isNegativeZero(right),
        "oxigraph",
      ),
  },
  {
    reason:
      "Oxigraph's xsd:decimal range: it holds 18 fractional digits in 128 bits, " +
      "so 0.5 * 0.000000000000000001 is an error there; sparql-engine keeps " +
      "sums, differences and products exact",
    explains: (generated) =>
      someOperands(
        generated,
        ANY_NODE,
        (left, right) =>
          outsideOxigraphDecimal(left) || outsideOxigraphDecimal(right),
      ),
  },
  {
    reason:
      "Oxigraph leaves some decimal quotients of valid operands unbound: zero " +
      "over a non-integral decimal (0 / 2.5) and quotients whose 128-bit " +
      "intermediate overflows (171 / -0.090909090909090909)",
    explains: oxigraphDropsQuotient,
  },
  {
    reason:
      "ordering NaN: XPath op:numeric-less-than and -greater-than answer false, " +
      "as sparql-engine does; Oxigraph leaves NaN < 0 unbound and makes NaN >= NaN true",
    explains: (generated) =>
      someOperands(
        generated,
        ["<", "<=", ">", ">="],
        (left, right) => isNaN(left) || isNaN(right),
      ),
  },
];

/** explainDisagreement returns the known cause of a disagreement, if any. */
export async function explainDisagreement(
  generated: ExpressionCase,
): Promise<DisagreementExplanation | undefined> {
  for (const explanation of DISAGREEMENT_EXPLANATIONS) {
    if (await explanation.explains(generated)) {
      return explanation;
    }
  }
  return undefined;
}
