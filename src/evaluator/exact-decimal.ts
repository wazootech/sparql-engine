/**
 * Exact decimal arithmetic for SUM and AVG: fixed-point arithmetic on (BigInt
 * significand, scale) pairs, which avoids the rounding error that Goldberg's
 * analysis shows in naive floating-point accumulation.
 * @see {@link https://doi.org/10.1145/103162.103163 Goldberg, "What Every Computer Scientist Should Know About Floating-Point Arithmetic," ACM Computing Surveys 23(1), 1991, pp. 5–48}
 */

import { formatExactDecimal, type ExactDecimal } from "@/term/exact-decimal.ts";
import { formatNumber, XSD_DECIMAL } from "@/term/mod.ts";

export {
  formatExactDecimal,
  parseExactDecimal,
  type ExactDecimal,
} from "@/term/exact-decimal.ts";

/** MAX_QUOTIENT_DIGITS bounds the search for a quotient that terminates. */
const MAX_QUOTIENT_DIGITS = 20;

/** sumExactDecimals adds the parts after aligning them to the widest scale. */
export function sumExactDecimals(parts: ExactDecimal[]): ExactDecimal {
  let scale = 0;
  for (const part of parts) {
    scale = Math.max(scale, part.scale);
  }
  let significand = 0n;
  for (const part of parts) {
    significand += part.significand * 10n ** BigInt(scale - part.scale);
  }
  return { significand, scale };
}

// See docs/05-testing.md for the Comunica version.
/**
 * divideExactDecimal divides by a positive count. A quotient that terminates is
 * returned exactly; any other is rounded to a double, the precision Comunica
 * reports.
 */
export function divideExactDecimal(value: ExactDecimal, count: number): string {
  const divisor = BigInt(count);
  let significand = value.significand;
  for (let extra = 0; extra <= MAX_QUOTIENT_DIGITS; extra++) {
    if (significand % divisor === 0n) {
      return formatExactDecimal({
        significand: significand / divisor,
        scale: value.scale + extra,
      });
    }
    significand *= 10n;
  }
  const quotient = parseFloat(formatExactDecimal(value)) / count;
  // A quotient beyond the range of a double drops its last digits instead.
  return Number.isFinite(quotient)
    ? formatNumber(quotient, XSD_DECIMAL)
    : formatExactDecimal({
        significand: value.significand / divisor,
        scale: value.scale,
      });
}
