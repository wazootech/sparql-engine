import {
  compareExactDecimals,
  parseExactDecimal,
} from "@/term/exact-decimal.ts";
import type { ExactDecimal } from "@/term/exact-decimal.ts";

/** binaryMidpoint represents (2 × lower + 1) × 2^exponent exactly. */
function binaryMidpoint(lower: number, exponent: number): ExactDecimal {
  const units = BigInt(2 * lower + 1);
  return exponent >= 0
    ? { significand: units << BigInt(exponent), scale: 0 }
    : { significand: units * 5n ** BigInt(-exponent), scale: -exponent };
}

/**
 * floatFromText rounds a decimal spelling to binary32. A binary64 parse
 * normally suffices. At an exact binary32 midpoint, check the original
 * digits before deciding which adjacent float wins.
 */
export function floatFromText(text: string, value: number): number {
  const rounded = Math.fround(value);
  const magnitude = Math.abs(value);
  if (rounded === value || !(magnitude < 2 ** 128)) {
    return rounded;
  }

  const exponent = Math.max(-149, Math.floor(Math.log2(magnitude)) - 23);
  const spacing = 2 ** exponent;
  const units = magnitude / spacing;
  const lower = Math.floor(units);
  if (units - lower !== 0.5) {
    return rounded;
  }

  // A long mantissa can offset a large exponent and still land at a float
  // midpoint. Bound expansion by the input length and binary32's range.
  const exact = parseExactDecimal(text, text.length + 150);
  if (exact === null) {
    return rounded;
  }
  const significand =
    exact.significand < 0n ? -exact.significand : exact.significand;
  const side = compareExactDecimals(
    { significand, scale: exact.scale },
    binaryMidpoint(lower, exponent - 1),
  );
  const adjacent = magnitude + side * (spacing / 2);
  return Math.fround(value < 0 ? -adjacent : adjacent);
}
