import type { RdfLiteral } from "@/parser/rdf-terms.ts";
import {
  compareNumericValues,
  DataFactory,
  formatNumber,
  numberFromNumeric,
  numericValue,
  XSD_DECIMAL,
  XSD_DOUBLE,
  XSD_FLOAT,
  XSD_INTEGER,
} from "@/term/mod.ts";
import {
  decimalArithmetic,
  exactDecimalOperand,
  roundExactDecimal,
} from "@/evaluator/decimal-arithmetic.ts";
import type {
  ArithmeticOperator,
  RoundingOperation,
} from "@/evaluator/decimal-arithmetic.ts";
import { formatExactDecimal } from "@/evaluator/exact-decimal.ts";
import { compareExactDecimals } from "@/term/exact-decimal.ts";
import { floatFromText } from "@/term/float-from-text.ts";

const { literal, namedNode } = DataFactory;

/**
 * promotedType is the XPath result type of a binary numeric operation on
 * operands that are not both integers: double if either is a double, else
 * float if either is a float, else decimal.
 */
function promotedType(a: RdfLiteral, b: RdfLiteral): string {
  const types = [a.datatype?.value, b.datatype?.value];
  if (types.includes(XSD_DOUBLE)) {
    return XSD_DOUBLE;
  }
  return types.includes(XSD_FLOAT) ? XSD_FLOAT : XSD_DECIMAL;
}

/** promotedNumber converts a parsed value to the operation's precision. */
function promotedNumber(
  value: number | bigint,
  term: RdfLiteral,
  datatype: string,
): number {
  const numeric = numberFromNumeric(value);
  if (datatype === XSD_FLOAT && term.datatype?.value !== XSD_FLOAT) {
    return floatFromText(term.value, numeric);
  }
  return numeric;
}

/** floatingArithmetic applies an operator to two JavaScript numbers. */
function floatingArithmetic(
  operator: ArithmeticOperator,
  a: number,
  b: number,
) {
  if (operator === "+") {
    return a + b;
  }
  if (operator === "-") {
    return a - b;
  }
  return operator === "*" ? a * b : a / b;
}

/**
 * numericArithmetic evaluates +, -, *, / with XPath numeric type promotion.
 * Integer +, -, * stay exact xsd:integer; any other integer or decimal pair is
 * exact xsd:decimal (see decimalArithmetic for quotients); a float or double
 * operand makes the result floating point. It returns undefined for a
 * non-numeric operand and for decimal division by zero.
 */
export function numericArithmetic(
  operator: ArithmeticOperator,
  a: RdfLiteral,
  b: RdfLiteral,
): RdfLiteral | undefined {
  const an = numericValue(a);
  const bn = numericValue(b);
  if (an === null || bn === null) {
    return undefined;
  }
  if (operator !== "/" && typeof an === "bigint" && typeof bn === "bigint") {
    const result =
      operator === "+" ? an + bn : operator === "-" ? an - bn : an * bn;
    return literal(result.toString(), namedNode(XSD_INTEGER));
  }
  const datatype = promotedType(a, b);
  const left = exactDecimalOperand(a, an);
  const right = exactDecimalOperand(b, bn);
  if (datatype === XSD_DECIMAL && left !== null && right !== null) {
    const exact = decimalArithmetic(operator, left, right);
    return exact === null
      ? undefined
      : literal(formatExactDecimal(exact), namedNode(XSD_DECIMAL));
  }
  const result = floatingArithmetic(
    operator,
    promotedNumber(an, a, datatype),
    promotedNumber(bn, b, datatype),
  );
  // Only xsd:float and xsd:double have values for infinity and NaN.
  if (datatype === XSD_DECIMAL && !Number.isFinite(result)) {
    return undefined;
  }
  return literal(formatNumber(result, datatype), namedNode(datatype));
}

/**
 * compareNumericTerms orders two numeric literals by value: exactly when both
 * are integers or decimals, and at the promoted precision otherwise. It returns null when
 * either is not numeric, and NaN when either value is NaN.
 */
export function compareNumericTerms(
  a: RdfLiteral,
  b: RdfLiteral,
): number | null {
  const an = numericValue(a);
  const bn = numericValue(b);
  if (an === null || bn === null) {
    return null;
  }
  const left = exactDecimalOperand(a, an);
  const right = exactDecimalOperand(b, bn);
  if (left !== null && right !== null) {
    return compareExactDecimals(left, right);
  }
  const datatype = promotedType(a, b);
  return compareNumericValues(
    promotedNumber(an, a, datatype),
    promotedNumber(bn, b, datatype),
  );
}

/**
 * negateNumeric implements unary minus: integers and decimals negate exactly
 * (a type derived from xsd:integer becomes xsd:integer), floats and doubles as
 * numbers. It returns undefined for a non-numeric operand.
 */
export function negateNumeric(value: RdfLiteral): RdfLiteral | undefined {
  const numeric = numericValue(value);
  if (numeric === null) {
    return undefined;
  }
  if (typeof numeric === "bigint") {
    return literal((-numeric).toString(), namedNode(XSD_INTEGER));
  }
  const datatype = value.datatype?.value ?? XSD_INTEGER;
  const exact = exactDecimalOperand(value, numeric);
  if (exact !== null) {
    const negated = { significand: -exact.significand, scale: exact.scale };
    return literal(formatExactDecimal(negated), namedNode(datatype));
  }
  return literal(formatNumber(-numeric, datatype), namedNode(datatype));
}

/**
 * roundDecimal implements ABS, CEIL, FLOOR, and ROUND exactly on an
 * xsd:decimal literal, given its parsed numeric value. It returns undefined for
 * any other datatype, which the caller rounds as a number.
 */
export function roundDecimal(
  operation: RoundingOperation,
  value: RdfLiteral,
  numeric: number | bigint,
): RdfLiteral | undefined {
  const exact =
    typeof numeric === "number" ? exactDecimalOperand(value, numeric) : null;
  if (exact === null) {
    return undefined;
  }
  const rounded = roundExactDecimal(operation, exact);
  return literal(formatExactDecimal(rounded), namedNode(XSD_DECIMAL));
}
