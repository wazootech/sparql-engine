import type { ExpressionCase, ExpressionNode } from "./expression-arbitrary.ts";

const INFIX = new Set([
  "+",
  "-",
  "*",
  "/",
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "&&",
  "||",
]);

/** renderExpression spells a tree as a SPARQL expression, fully parenthesized. */
export function renderExpression(node: ExpressionNode): string {
  if (node.op === "lit") {
    return `(${node.text ?? ""})`;
  }
  if (node.op === "var") {
    return node.text ?? "";
  }
  const args = node.args.map(renderExpression);
  if (INFIX.has(node.op)) {
    return `(${args[0]} ${node.op} ${args[1]})`;
  }
  if (node.op === "neg") {
    return `(-${args[0]})`;
  }
  if (node.op === "!") {
    return `(!${args[0]})`;
  }
  return `${node.op}(${args.join(", ")})`;
}

/** renderQuery builds the SELECT for a case; ?i numbers the rows. */
export function renderQuery(generated: ExpressionCase): string {
  const rows = generated.rows
    .map(
      (row, index) =>
        `(${index} ${row.map((cell) => cell ?? "UNDEF").join(" ")})`,
    )
    .join(" ");
  const values = `VALUES (?i ?n ?t ?b) { ${rows} }`;
  const expression = renderExpression(generated.expression);
  if (generated.form === "filter") {
    return `SELECT ?i WHERE { ${values} FILTER(${expression}) }`;
  }
  return `SELECT ?i ?x WHERE { ${values} BIND(${expression} AS ?x) }`;
}
