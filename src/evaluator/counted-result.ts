import { copiedText } from "@/evaluator/counted-text.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type {
  AggregateExpression,
  ExistsExpression,
  FunctionCallExpression,
  MembershipExpression,
  OperationExpression,
} from "@/parser/ast.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { DataFactory, XSD_STRING } from "@/term/mod.ts";

/** SHORT_RESULT is how long a text is that TERM_BYTES covers. */
const SHORT_RESULT = 12;

/**
 * SELF_COUNTED names the operations and aggregates that return a term or a text
 * that was there before, or that count and copy what they build themselves.
 * Whatever is not here counts by default.
 */
const SELF_COUNTED = new Set<string>([
  XSD_STRING,
  "coalesce",
  "concat",
  "datatype",
  "encode-for-uri",
  "encode_for_uri",
  "group_concat",
  "if",
  "iri",
  "lang",
  "max",
  "min",
  "object",
  "predicate",
  "replace",
  "sample",
  "str",
  "strafter",
  "strbefore",
  "strdt",
  "strlang",
  "strlangdir",
  "struuid",
  "subject",
  "substr",
  "uri",
  "uuid",
]);

/**
 * countedResult counts the text of a value that an operation, a function or an
 * aggregate returned, and returns the value with a copy of it.
 */
export function countedResult(
  expression:
    | AggregateExpression
    | ExistsExpression
    | FunctionCallExpression
    | MembershipExpression
    | OperationExpression,
  value: RdfTerm | undefined,
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  if (
    limits?.measures !== true ||
    value === undefined ||
    value.termType === "Quad" ||
    value.value.length <= SHORT_RESULT ||
    SELF_COUNTED.has(resultName(expression))
  ) {
    return value;
  }
  limits.countText(value.value.length);
  return copiedTerm(value, limits);
}

/** resultName returns the name of what an expression calls. */
function resultName(
  expression:
    | AggregateExpression
    | ExistsExpression
    | FunctionCallExpression
    | MembershipExpression
    | OperationExpression,
): string {
  if (expression.type === "aggregate") {
    return expression.aggregation;
  }
  if (expression.type === "functionCall") {
    const called = expression.function;
    return typeof called === "string" ? called : called.value;
  }
  return expression.operator;
}

/** copiedTerm returns a term with a copy of its text. */
function copiedTerm(term: RdfTerm, limits: ExecutionLimits): RdfTerm {
  switch (term.termType) {
    case "NamedNode":
      return DataFactory.namedNode(copiedText(term.value, limits));
    case "Literal": {
      const text = copiedText(term.value, limits);
      return term.language === undefined || term.language === ""
        ? DataFactory.literal(text, term.datatype)
        : DataFactory.literal(text, {
            language: term.language,
            direction: term.direction ?? "",
          });
    }
    default:
      return term;
  }
}
