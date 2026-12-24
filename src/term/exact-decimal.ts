/** ExactDecimal is a decimal held without rounding: significand × 10^-scale. */
export interface ExactDecimal {
  significand: bigint;
  scale: number;
}

const DECIMAL_FORM = /^([+-]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/;

/** MAX_EXPONENT bounds the power of ten an exponent form may expand to. */
const MAX_EXPONENT = 400;

/**
 * parseExactDecimal reads a numeric lexical form, ignoring surrounding
 * whitespace and accepting an exponent as the numeric parser does. It returns
 * null for any other form, or for an exponent too large to expand.
 */
export function parseExactDecimal(
  text: string,
  maxExponent = MAX_EXPONENT,
): ExactDecimal | null {
  const match = DECIMAL_FORM.exec(text.trim());
  if (match === null) {
    return null;
  }
  const whole = match[2] ?? "";
  const fraction = match[3] ?? "";
  if (whole === "" && fraction === "") {
    return null;
  }
  const exponent = match[4] === undefined ? 0 : parseInt(match[4], 10);
  if (Math.abs(exponent) > maxExponent) {
    return null;
  }
  const magnitude = BigInt(whole + fraction);
  const significand = match[1] === "-" ? -magnitude : magnitude;
  const scale = fraction.length - exponent;
  if (scale >= 0) {
    return { significand, scale };
  }
  return { significand: significand * 10n ** BigInt(-scale), scale: 0 };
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

/**
 * plainDecimal shortens decimal text without changing its value: no plus sign,
 * no outer zeros, and no bare point. It works on the text alone, so a long
 * decimal keeps every digit and costs no big-number arithmetic.
 */
export function plainDecimal(text: string): string {
  const negative = text.startsWith("-");
  const digits = negative || text.startsWith("+") ? text.slice(1) : text;
  const point = digits.indexOf(".");
  const whole = point === -1 ? digits : digits.slice(0, point);
  let start = 0;
  while (start < whole.length - 1 && whole[start] === "0") start++;
  let end = digits.length;
  while (end > point + 1 && digits[end - 1] === "0") end--;
  const fraction = point === -1 ? "" : digits.slice(point + 1, end);
  const kept = whole === "" ? "0" : whole.slice(start);
  const plain = fraction === "" ? kept : `${kept}.${fraction}`;
  return negative && plain !== "0" ? `-${plain}` : plain;
}

/** alignExactDecimals scales two decimals to their wider scale. */
export function alignExactDecimals(
  a: ExactDecimal,
  b: ExactDecimal,
): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.significand * 10n ** BigInt(scale - a.scale),
    b.significand * 10n ** BigInt(scale - b.scale),
    scale,
  ];
}

/** compareExactDecimals orders two exact decimals: -1, 0, or 1. */
export function compareExactDecimals(a: ExactDecimal, b: ExactDecimal): number {
  const [left, right] = alignExactDecimals(a, b);
  return left < right ? -1 : left > right ? 1 : 0;
}
