import {
  XSD,
  XSD_DECIMAL,
  XSD_DOUBLE,
  XSD_FLOAT,
  XSD_INTEGER,
} from "@/term/numeric.ts";

const INTEGER_FORM = /^[+-]?[0-9]+$/;
const DECIMAL_FORM = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
const DOUBLE_FORM =
  /^(?:[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[+-]?INF|NaN)$/;

/** IntegerRange is the lowest and highest value of a type; null is no limit. */
type IntegerRange = [string | null, string | null];

/** INTEGER_RANGES has the limits XML Schema puts on each integer type. */
const INTEGER_RANGES: ReadonlyMap<string, IntegerRange> = new Map<
  string,
  IntegerRange
>([
  [XSD_INTEGER, [null, null]],
  [`${XSD}nonPositiveInteger`, [null, "0"]],
  [`${XSD}negativeInteger`, [null, "-1"]],
  [`${XSD}nonNegativeInteger`, ["0", null]],
  [`${XSD}positiveInteger`, ["1", null]],
  [`${XSD}long`, ["-9223372036854775808", "9223372036854775807"]],
  [`${XSD}int`, ["-2147483648", "2147483647"]],
  [`${XSD}short`, ["-32768", "32767"]],
  [`${XSD}byte`, ["-128", "127"]],
  [`${XSD}unsignedLong`, ["0", "18446744073709551615"]],
  [`${XSD}unsignedInt`, ["0", "4294967295"]],
  [`${XSD}unsignedShort`, ["0", "65535"]],
  [`${XSD}unsignedByte`, ["0", "255"]],
]);

/**
 * isNumericLexicalForm reports whether text is in the lexical space that XML
 * Schema 1.1 gives a numeric datatype, so out of range is invalid too. Space
 * around the text is invalid: RDF maps a lexical form as it is, without the
 * whitespace handling of XML.
 */
export function isNumericLexicalForm(text: string, datatype: string): boolean {
  if (datatype === XSD_DECIMAL) {
    return DECIMAL_FORM.test(text);
  }
  if (datatype === XSD_FLOAT || datatype === XSD_DOUBLE) {
    return DOUBLE_FORM.test(text);
  }
  const range = INTEGER_RANGES.get(datatype);
  if (range === undefined || !INTEGER_FORM.test(text)) {
    return false;
  }
  const [lowest, highest] = range;
  if (lowest === null && highest === null) {
    return true;
  }
  const value = BigInt(text);
  return (
    (lowest === null || value >= BigInt(lowest)) &&
    (highest === null || value <= BigInt(highest))
  );
}
