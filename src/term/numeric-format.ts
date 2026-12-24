import { formatExactDecimal, parseExactDecimal } from "@/term/exact-decimal.ts";
import { XSD_DOUBLE, XSD_FLOAT } from "@/term/numeric.ts";

/** shortestFloat renders a finite, nonzero float with the fewest significant decimal digits. */
function shortestFloat(value: number): string {
  const exponent = Math.floor(Math.log10(Math.abs(value)));
  // Nine significant decimal digits suffice to round-trip any binary32 value.
  for (let precision = 1; precision < 9; precision++) {
    const nearest = parseFloat(value.toPrecision(precision));
    if (Math.fround(nearest) === value) {
      return String(nearest);
    }
    // At powers of two the rounding interval can be wider on one side.
    // If the nearest decimal misses it, check the next closest on the other side.
    const step = 10 ** (exponent - precision + 1);
    const adjacent = nearest + Math.sign(value - nearest) * step;
    const candidate = parseFloat(adjacent.toPrecision(precision));
    if (Math.fround(candidate) === value) {
      return String(candidate);
    }
  }
  return String(parseFloat(value.toPrecision(9)));
}

// See docs/05-testing.md for the Comunica version.
/**
 * formatNumber renders a numeric value's Number string form. No datatype
 * padding is applied: like Comunica, decimal results use plain JS string
 * forms (6/3 -> "2", not "2.0"). Float results round to binary32 and
 * use the shortest decimal that round-trips. Double results use the Number
 * string form and preserve negative zero. Infinity and NaN take their
 * XML Schema spellings. Any other type has no exponent form, so its digits are
 * written out ("0.0000001", not "1e-7").
 */
export function formatNumber(value: number, datatype: string): string {
  const singlePrecision = datatype === XSD_FLOAT;
  if (singlePrecision) {
    value = Math.fround(value);
  }
  if (Number.isNaN(value)) {
    return "NaN";
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? "INF" : "-INF";
  }
  if (Object.is(value, -0) && (singlePrecision || datatype === XSD_DOUBLE)) {
    return "-0";
  }
  if (singlePrecision && value !== 0) {
    return shortestFloat(value);
  }
  const text = String(value);
  if (singlePrecision || datatype === XSD_DOUBLE || !text.includes("e")) {
    return text;
  }
  const exact = parseExactDecimal(text);
  return exact === null ? text : formatExactDecimal(exact);
}

/**
 * canonicalDouble renders a number in the canonical XPath double lexical
 * form: a mantissa with at least one decimal digit and an exponent with no
 * leading plus ("3.0E0", "1.5E0", "1.0E21", "INF", "-INF").
 */
export function canonicalDouble(n: number): string {
  if (Number.isNaN(n)) {
    return "NaN";
  }
  if (n === 0) {
    return Object.is(n, -0) ? "-0.0E0" : "0.0E0";
  }
  if (!Number.isFinite(n)) {
    return n > 0 ? "INF" : "-INF";
  }
  const [mantissa, exponent] = n.toExponential().split("e");
  const mantissaFixed = mantissa.includes(".") ? mantissa : `${mantissa}.0`;
  const exponentText = exponent.startsWith("+") ? exponent.slice(1) : exponent;
  return `${mantissaFixed}E${exponentText}`;
}
