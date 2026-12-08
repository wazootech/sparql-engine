import type { ExpressionCase, ExpressionNode } from "./expression-arbitrary.ts";

/** ExpressionExclusion names a known difference the property does not test. */
export interface ExpressionExclusion {
  /** reason says why the difference is intended or where it is tracked. */
  reason: string;
  /** matches is true for a node whose subtree shows the difference. */
  matches(node: ExpressionNode, generated: ExpressionCase): boolean;
}

/** someNode is true when the tree has a node that passes the test. */
function someNode(
  node: ExpressionNode,
  test: (node: ExpressionNode) => boolean,
): boolean {
  return test(node) || node.args.some((arg) => someNode(arg, test));
}

/**
 * passesThrough is true when a numeric expression can yield an input term
 * unchanged: a literal, a variable, or IF or COALESCE over one.
 */
function passesThrough(node: ExpressionNode): boolean {
  if (node.op === "lit" || node.op === "var") {
    return true;
  }
  if (node.op === "IF") {
    return node.args.slice(1).some(passesThrough);
  }
  return node.op === "COALESCE" && node.args.some(passesThrough);
}

const ORDERING = new Set(["<", "<=", ">", ">="]);
const ARITHMETIC = new Set(["+", "-", "*", "/"]);

/**
 * mayBeFloat is true when a numeric expression can be an xsd:float: it holds
 * a float literal, or reads ?n where a row binds ?n to one.
 */
function mayBeFloat(node: ExpressionNode, generated: ExpressionCase): boolean {
  const floatRow = generated.rows.some(
    ([numeric]) => numeric?.includes("#float>") ?? false,
  );
  return someNode(
    node,
    (n) => n.literalType === "float" || (n.op === "var" && floatRow),
  );
}

const FLOATING_TYPES = new Set(["double", "float", "double-special"]);

/** mayBeFloating is true when a numeric expression can be a double or float. */
function mayBeFloating(
  node: ExpressionNode,
  generated: ExpressionCase,
): boolean {
  const floatingRow = generated.rows.some(([numeric]) =>
    /e|#float>|#double>/.test(numeric ?? ""),
  );
  return someNode(
    node,
    (n) =>
      FLOATING_TYPES.has(n.literalType ?? "") ||
      (n.op === "var" && n.kind === "numeric" && floatingRow),
  );
}

/** mayBeLangTagged is true when a string expression can carry a language. */
function mayBeLangTagged(node: ExpressionNode): boolean {
  return someNode(node, (n) => n.literalType === "lang" || n.op === "var");
}

/**
 * EXPRESSION_EXCLUSIONS lists cases left out on purpose, each an intended
 * difference or a tracked bug. The generator already keeps `=` and `!=` to
 * operands of one kind: SPARQL 1.1 §17.4.1.7 makes `1 = "1"` a type error, so
 * sparql-engine leaves it unbound, while Oxigraph answers false.
 */
export const EXPRESSION_EXCLUSIONS: ExpressionExclusion[] = [
  {
    reason:
      "sameTerm on numbers compares spellings: sparql-engine keeps a literal as " +
      'written ("0"^^xsd:int, 0e0) and Oxigraph canonicalizes it (0, 0.0E0), ' +
      "so sameTerm(?n, FLOOR(?n)) differs",
    matches: (node) => node.op === "sameTerm",
  },
  {
    reason:
      "STR of a numeric spelling: for an input term sparql-engine returns the " +
      'lexical form as written (SPARQL 1.1 §17.4.2.5, STR(1.50) is "1.50") and ' +
      "Oxigraph a canonical one; for a computed double or float the spelling is " +
      'implementation-defined ("0.0E0" and "0")',
    matches: (node, generated) => {
      const [arg] = node.args;
      return (
        node.op === "STR" &&
        arg?.kind === "numeric" &&
        (passesThrough(arg) || mayBeFloating(arg, generated))
      );
    },
  },
  {
    reason:
      "ordering language-tagged strings: SPARQL 1.1 §17.3 defines < and > for " +
      "simple literals and xsd:string only, so sparql-engine (like Comunica) " +
      "gives a type error; Oxigraph orders them",
    matches: (node) =>
      ORDERING.has(node.op) &&
      node.args[0]?.kind === "string" &&
      node.args.some(mayBeLangTagged),
  },
  {
    reason:
      "xsd:float arithmetic runs in double precision (wazootech/sparql-engine#345)",
    matches: (node, generated) =>
      ARITHMETIC.has(node.op) &&
      node.args.some((arg) => mayBeFloat(arg, generated)),
  },
];

/** exclusionFor returns the first exclusion that covers a case, if any. */
export function exclusionFor(
  generated: ExpressionCase,
): ExpressionExclusion | undefined {
  return EXPRESSION_EXCLUSIONS.find((exclusion) =>
    someNode(generated.expression, (node) =>
      exclusion.matches(node, generated),
    ),
  );
}
