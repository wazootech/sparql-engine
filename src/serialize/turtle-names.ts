const BASE =
  "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const CHARS = `${BASE}_0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040-`;

/** PN_PREFIX matches a prefix name of the Turtle grammar, the empty one included. */
const PN_PREFIX = new RegExp(
  `^(?:[${BASE}](?:[${CHARS}.]*[${CHARS}])?)?$`,
  "u",
);

/**
 * checkPrefixName throws when a prefix name can't be written in Turtle, such as
 * `_`, which marks blank nodes, or a name that starts with a digit.
 */
export function checkPrefixName(prefix: string): void {
  if (!PN_PREFIX.test(prefix)) {
    throw new RangeError(`Invalid prefix name: ${JSON.stringify(prefix)}`);
  }
}

/** LONE_SURROGATE matches a surrogate that is not part of a pair. */
const LONE_SURROGATE = /\p{Surrogate}/u;

/** checkText throws when text has a lone surrogate, which UTF-8 can't encode. */
export function checkText(text: string, what: string): void {
  if (LONE_SURROGATE.test(text)) {
    throw new RangeError(`Invalid ${what}: it has a lone surrogate`);
  }
}
