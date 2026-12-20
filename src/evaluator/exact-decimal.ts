/**
 * Exact decimal arithmetic for SUM and AVG: fixed-point arithmetic on (BigInt
 * significand, scale) pairs, which avoids the rounding error that Goldberg's
 * analysis shows in naive floating-point accumulation.
 * @see {@link https://doi.org/10.1145/103162.103163 Goldberg, "What Every Computer Scientist Should Know About Floating-Point Arithmetic," ACM Computing Surveys 23(1), 1991, pp. 5–48}
 */

import type { ExactDecimal } from "@/term/exact-decimal.ts";

export { parseExactDecimal, type ExactDecimal } from "@/term/exact-decimal.ts";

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

/**
 * formatExactDecimal renders a decimal with trailing fractional zeros stripped
 * ("111"/1 -> "11.1", "30"/1 -> "3").
 */
export function formatExactDecimal(value: ExactDecimal): string {
  const negative = value.significand < 0n;
  const digits = (negative ? -value.significand : value.significand)
    .toString()
    .padStart(value.scale + 1, "0");
  const split = digits.length - value.scale;
  const whole = digits.slice(0, split);
  const fraction = digits.slice(split).replace(/0+$/, "");
  const text = fraction === "" ? whole : `${whole}.${fraction}`;
  return negative ? `-${text}` : text;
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
  return String(parseFloat(formatExactDecimal(value)) / count);
}
