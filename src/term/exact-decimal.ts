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
