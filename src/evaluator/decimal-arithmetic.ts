import type { RdfLiteral } from "@/parser/rdf-terms.ts";
import { XSD_DECIMAL } from "@/term/mod.ts";
import { parseExactDecimal } from "@/evaluator/exact-decimal.ts";
import type { ExactDecimal } from "@/evaluator/exact-decimal.ts";

/** ArithmeticOperator is one of the four SPARQL binary arithmetic operators. */
export type ArithmeticOperator = "+" | "-" | "*" | "/";

/**
 * DECIMAL_DIVISION_DIGITS is the least number of fractional digits a decimal
 * quotient keeps; further digits are truncated toward zero. XPath leaves the
 * precision of op:numeric-divide on xsd:decimal to the implementation, and XML
 * Schema 1.0 requires processors to support at least 18 decimal digits.
 * Oxigraph keeps exactly 18 fractional digits and truncates, so quotients in
 * its range agree with it digit for digit (1 / 3 is 0.333333333333333333).
 */
export const DECIMAL_DIVISION_DIGITS = 18;

/**
 * exactDecimalOperand reads an xsd:integer-family or xsd:decimal operand as an
 * exact decimal, given its parsed numeric value. It returns null for xsd:float,
 * xsd:double, and decimal lexical forms the exact parser does not read.
 */
export function exactDecimalOperand(
  term: RdfLiteral,
  numeric: number | bigint,
): ExactDecimal | null {
  if (typeof numeric === "bigint") {
    return { significand: numeric, scale: 0 };
  }
  if (term.datatype?.value !== XSD_DECIMAL) {
    return null;
  }
  return parseExactDecimal(term.value);
}

/** aligned scales two decimals to their wider scale. */
function aligned(a: ExactDecimal, b: ExactDecimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.significand * 10n ** BigInt(scale - a.scale),
    b.significand * 10n ** BigInt(scale - b.scale),
    scale,
  ];
}

/**
 * divideDecimals divides with at least DECIMAL_DIVISION_DIGITS fractional
 * digits, and at least as many as the dividend, so dividing by one is exact.
 * It returns null for division by zero.
 */
function divideDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal | null {
  if (b.significand === 0n) {
    return null;
  }
  const scale = Math.max(DECIMAL_DIVISION_DIGITS, a.scale);
  // a / b = (a.significand * 10^shift / b.significand) * 10^-scale.
  const shift = scale + b.scale - a.scale;
  const numerator = a.significand * 10n ** BigInt(Math.max(shift, 0));
  const denominator = b.significand * 10n ** BigInt(Math.max(-shift, 0));
  // BigInt division truncates toward zero.
  return { significand: numerator / denominator, scale };
}

/**
 * decimalArithmetic applies a binary operator to two exact decimals. Sums,
 * differences, and products are exact; quotients follow divideDecimals. It
 * returns null for division by zero.
 */
export function decimalArithmetic(
  operator: ArithmeticOperator,
  a: ExactDecimal,
  b: ExactDecimal,
): ExactDecimal | null {
  if (operator === "*") {
    return {
      significand: a.significand * b.significand,
      scale: a.scale + b.scale,
    };
  }
  if (operator === "/") {
    return divideDecimals(a, b);
  }
  const [left, right, scale] = aligned(a, b);
  return { significand: operator === "+" ? left + right : left - right, scale };
}

/** compareExactDecimals orders two exact decimals: -1, 0, or 1. */
export function compareExactDecimals(a: ExactDecimal, b: ExactDecimal): number {
  const [left, right] = aligned(a, b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** RoundingOperation is one of the SPARQL rounding functions. */
export type RoundingOperation = "abs" | "ceil" | "floor" | "round";

/** floorDecimal rounds toward negative infinity to an integer-valued decimal. */
function floorDecimal(value: ExactDecimal): ExactDecimal {
  const unit = 10n ** BigInt(value.scale);
  const quotient = value.significand / unit;
  const below = value.significand < 0n && value.significand % unit !== 0n;
  return { significand: below ? quotient - 1n : quotient, scale: 0 };
}

/**
 * roundExactDecimal implements ABS, CEIL, FLOOR, and ROUND on an exact
 * decimal. ROUND rounds half toward positive infinity, as XPath fn:round does
 * (ROUND(2.5) is 3, ROUND(-2.5) is -2).
 */
export function roundExactDecimal(
  operation: RoundingOperation,
  value: ExactDecimal,
): ExactDecimal {
  if (operation === "abs") {
    const negative = value.significand < 0n;
    return {
      significand: negative ? -value.significand : value.significand,
      scale: value.scale,
    };
  }
  if (operation === "floor") {
    return floorDecimal(value);
  }
  if (operation === "ceil") {
    const negated = floorDecimal({
      significand: -value.significand,
      scale: value.scale,
    });
    return { significand: -negated.significand, scale: 0 };
  }
  const [shifted, half, scale] = aligned(value, { significand: 5n, scale: 1 });
  return floorDecimal({ significand: shifted + half, scale });
}
