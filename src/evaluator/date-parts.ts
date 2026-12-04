import type { RdfLiteral, RdfTerm } from "@/parser/rdf-terms.ts";
import { parseCalendar } from "@/term/datetime.ts";
import {
  DataFactory,
  formatNumber,
  parseDateTime,
  timezoneDurationLexical,
  XSD_DATETIME,
  XSD_DAYTIME_DURATION,
  XSD_DECIMAL,
} from "@/term/mod.ts";

const { literal, namedNode } = DataFactory;

/**
 * dateSeconds implements SECONDS: the seconds (including any fraction) of an
 * xsd:dateTime literal as a decimal literal.
 */
export function dateSeconds(
  value: RdfTerm | undefined,
): RdfLiteral | undefined {
  if (
    value === undefined ||
    value.termType !== "Literal" ||
    value.datatype?.value !== XSD_DATETIME
  ) {
    return undefined;
  }
  const parts = parseDateTime(value.value);
  if (parts === null) {
    return undefined;
  }
  return literal(
    formatNumber(parts.seconds, XSD_DECIMAL),
    namedNode(XSD_DECIMAL),
  );
}

/**
 * dateTimezone implements TIMEZONE: the signed UTC offset of an xsd:dateTime
 * literal as an xsd:dayTimeDuration literal; a literal without a timezone
 * is an evaluation error.
 */
export function dateTimezone(
  value: RdfTerm | undefined,
): RdfLiteral | undefined {
  if (value === undefined || value.termType !== "Literal") {
    return undefined;
  }
  const parts = parseCalendar(value.value, value.datatype?.value ?? "");
  if (parts === null || !parts.hasTimezone) {
    return undefined;
  }
  return literal(
    timezoneDurationLexical(parts.timezoneMinutes),
    namedNode(XSD_DAYTIME_DURATION),
  );
}
