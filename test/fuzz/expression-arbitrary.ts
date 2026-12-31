import * as fc from "fast-check";
import type { Arbitrary } from "fast-check";

/**
 * Generators for the expression differential test: random typed literals,
 * non-literal terms (an IRI, a blank node, a triple term), and expression
 * trees over them. Trees are typed by the kind of value they make,
 * so `=` and `!=` only meet operands of one kind (see EXPRESSION_EXCLUSIONS in
 * expression-normalize.ts for why).
 */

/**
 * ExpressionKind is the static kind of value an expression produces. A "term"
 * is an IRI, a blank node, or a triple term: only a leaf has that kind, so a
 * generated expression never returns one (blank-node labels differ by engine).
 */
export type ExpressionKind = "numeric" | "string" | "boolean" | "term";

/** ValueKind is a kind that literals, variables, and trees produce. */
type ValueKind = Exclude<ExpressionKind, "term">;

/** ExpressionNode is one node of a generated expression tree. */
export interface ExpressionNode {
  /** op is "lit", "var", an operator ("+", "neg", "!"), or a function name. */
  op: string;
  kind: ExpressionKind;
  args: ExpressionNode[];
  /** text is the SPARQL spelling of a literal or variable. */
  text?: string;
  /** literalType names a literal's datatype family ("decimal", "lang"). */
  literalType?: string;
}

/** ExpressionCase is one generated query: data rows and an expression. */
export interface ExpressionCase {
  /** rows hold ?n, ?t, and ?b for each solution; null is UNDEF. */
  rows: Array<[string | null, string | null, string | null]>;
  expression: ExpressionNode;
  /** form says whether the expression runs in BIND or FILTER. */
  form: "bind" | "filter";
}

const XSD = "http://www.w3.org/2001/XMLSchema#";
const typed = (value: string, type: string) => `"${value}"^^<${XSD}${type}>`;

/** literalNode builds a literal leaf. */
function literalNode(kind: ExpressionKind, literalType: string, text: string) {
  return { op: "lit", kind, args: [], text, literalType } as ExpressionNode;
}

const decimalText = fc
  .tuple(fc.integer({ min: -2000, max: 2000 }), fc.integer({ min: 1, max: 3 }))
  .map(([digits, scale]) => {
    const magnitude = String(Math.abs(digits)).padStart(scale + 1, "0");
    const point = magnitude.length - scale;
    const sign = digits < 0 ? "-" : "";
    return `${sign}${magnitude.slice(0, point)}.${magnitude.slice(point)}`;
  });

const numericLiteral: Arbitrary<ExpressionNode> = fc.oneof(
  fc
    .integer({ min: -20, max: 20 })
    .map((n) => literalNode("numeric", "integer", String(n))),
  decimalText.map((text) => literalNode("numeric", "decimal", text)),
  fc
    .tuple(fc.integer({ min: -200, max: 200 }), fc.integer({ min: -2, max: 2 }))
    .map(([m, e]) => literalNode("numeric", "double", `${m}e${e}`)),
  decimalText.map((text) =>
    literalNode("numeric", "float", typed(text, "float")),
  ),
  fc
    .integer({ min: -9, max: 9 })
    .map((n) => literalNode("numeric", "int", typed(String(n), "int"))),
  fc
    .constantFrom("INF", "-INF", "NaN")
    .map((text) =>
      literalNode("numeric", "double-special", typed(text, "double")),
    ),
);

const stringLiteral: Arbitrary<ExpressionNode> = fc.oneof(
  fc
    .constantFrom('""', '"abc"', '"1"', '"A b"', '"été"', '"1.5"')
    .map((text) => literalNode("string", "string", text)),
  fc
    .constantFrom('"a"@en', '"Abc"@en-us', '"b"@fr')
    .map((text) => literalNode("string", "lang", text)),
  fc.constant(literalNode("string", "xsd-string", typed("x", "string"))),
);

const booleanLiteral: Arbitrary<ExpressionNode> = fc
  .constantFrom("true", "false")
  .map((text) => literalNode("boolean", "boolean", text));

/**
 * nonLiteral generates a term no string function accepts: a type error in
 * STR, STRLEN, CONCAT, and the rest (SPARQL 1.1 §17.4), and in an xsd:string
 * cast for anything but an IRI (§17.5).
 */
const nonLiteral: Arbitrary<ExpressionNode> = fc.constantFrom(
  literalNode("term", "iri", "<urn:o>"),
  { op: "BNODE", kind: "term", args: [] },
  literalNode("term", "triple", "<<( <urn:s> <urn:p> <urn:o> )>>"),
);

/** XSD_STRING_CAST is the xsd:string constructor, spelled as a function. */
const XSD_STRING_CAST = `<${XSD}string>`;

/** LITERALS maps a kind to its literal generator. */
export const LITERALS: Record<ValueKind, Arbitrary<ExpressionNode>> = {
  numeric: numericLiteral,
  string: stringLiteral,
  boolean: booleanLiteral,
};

/** VARIABLES maps a kind to the VALUES variable holding values of that kind. */
const VARIABLES: Record<ValueKind, string> = {
  numeric: "?n",
  string: "?t",
  boolean: "?b",
};

const variable = (kind: ValueKind) =>
  fc.constant<ExpressionNode>({
    op: "var",
    kind,
    args: [],
    text: VARIABLES[kind],
  });

/** apply builds an operator node from argument generators. */
function apply(
  op: string,
  kind: ExpressionKind,
  ...args: Array<Arbitrary<ExpressionNode>>
) {
  return fc
    .tuple(...args)
    .map((built): ExpressionNode => ({ op, kind, args: built }));
}

type Tie = (key: ValueKind) => Arbitrary<ExpressionNode>;

const depth = {
  maxDepth: 3,
  depthIdentifier: "expression",
  withCrossShrink: true,
} as const;

function numericTree(tie: Tie): Arbitrary<ExpressionNode> {
  const [n, t, b] = [tie("numeric"), tie("string"), tie("boolean")];
  return fc.oneof(
    depth,
    fc.oneof(numericLiteral, variable("numeric")),
    ...["+", "-", "*", "/"].map((op) => apply(op, "numeric", n, n)),
    apply("+", "numeric", n, t),
    ...["neg", "ABS", "ROUND", "CEIL", "FLOOR"].map((op) =>
      apply(op, "numeric", n),
    ),
    apply("STRLEN", "numeric", t),
    ...["STRLEN", "ABS"].map((op) => apply(op, "numeric", nonLiteral)),
    apply("+", "numeric", n, nonLiteral),
    apply("IF", "numeric", b, n, n),
    apply("COALESCE", "numeric", n, n),
  );
}

function stringTree(tie: Tie): Arbitrary<ExpressionNode> {
  const [n, t, b] = [tie("numeric"), tie("string"), tie("boolean")];
  return fc.oneof(
    depth,
    fc.oneof(stringLiteral, variable("string")),
    apply("STR", "string", n),
    apply("STR", "string", t),
    apply("CONCAT", "string", t, t),
    ...["UCASE", "LCASE", "LANG"].map((op) => apply(op, "string", t)),
    ...["STR", "UCASE", "LANG", XSD_STRING_CAST].map((op) =>
      apply(op, "string", nonLiteral),
    ),
    apply(XSD_STRING_CAST, "string", t),
    apply("CONCAT", "string", t, nonLiteral),
    apply("IF", "string", b, t, t),
    apply("COALESCE", "string", t, t),
  );
}

function booleanTree(tie: Tie): Arbitrary<ExpressionNode> {
  const [n, t, b] = [tie("numeric"), tie("string"), tie("boolean")];
  const compared = ["=", "!=", "<", "<=", ">", ">="];
  return fc.oneof(
    depth,
    fc.oneof(booleanLiteral, variable("boolean")),
    ...compared.map((op) => apply(op, "boolean", n, n)),
    ...compared.map((op) => apply(op, "boolean", t, t)),
    ...["=", "!=", "&&", "||"].map((op) => apply(op, "boolean", b, b)),
    apply("!", "boolean", b),
    apply("ISNUMERIC", "boolean", fc.oneof(n, t)),
    ...["ISNUMERIC", "isIRI", "isBLANK", "isLITERAL", "!"].map((op) =>
      apply(op, "boolean", nonLiteral),
    ),
    ...["=", "!="].map((op) => apply(op, "boolean", nonLiteral, nonLiteral)),
    apply("IF", "boolean", nonLiteral, b, b),
    apply("sameTerm", "boolean", n, n),
    apply("IF", "boolean", b, b, b),
    apply("COALESCE", "boolean", b, b),
  );
}

const trees = fc.letrec<Record<ValueKind, ExpressionNode>>((tie) => ({
  numeric: numericTree(tie as Tie),
  string: stringTree(tie as Tie),
  boolean: booleanTree(tie as Tie),
}));

/** expressionTree generates a tree of any kind. */
export const expressionTree: Arbitrary<ExpressionNode> = fc.oneof(
  trees.numeric,
  trees.string,
  trees.boolean,
);

const cell = (kind: ValueKind) =>
  fc.option(
    LITERALS[kind].map((leaf) => leaf.text ?? ""),
    { freq: 6 },
  );

/** expressionCase generates rows, a tree, and the clause it runs in. */
export const expressionCase: Arbitrary<ExpressionCase> = fc.record({
  rows: fc.array(fc.tuple(cell("numeric"), cell("string"), cell("boolean")), {
    minLength: 1,
    maxLength: 3,
  }),
  expression: expressionTree,
  form: fc.constantFrom("bind" as const, "filter" as const),
});
