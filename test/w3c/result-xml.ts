/** XmlNode is one element of a parsed SPARQL XML results document. */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&([^;&\s]*);?/g, (match, name: string) => {
    if (!match.endsWith(";")) throw new Error(`Bad XML entity: ${match}`);
    const code = /^#(?:x([0-9A-Fa-f]+)|([0-9]+))$/.exec(name);
    if (code) {
      return String.fromCodePoint(
        code[1] ? Number.parseInt(code[1], 16) : Number(code[2]),
      );
    }
    if (!Object.hasOwn(ENTITIES, name)) {
      throw new Error(`Unknown XML entity: ${match}`);
    }
    return ENTITIES[name];
  });
}

const ATTRIBUTE = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;
  while (source.slice(index).trim() !== "") {
    ATTRIBUTE.lastIndex = index;
    const match = ATTRIBUTE.exec(source);
    if (!match) throw new Error(`Bad XML attributes: ${source}`);
    attrs[match[1]] = decodeEntities(match[2] ?? match[3]);
    index = ATTRIBUTE.lastIndex;
  }
  return attrs;
}

// One token: a prolog or comment, a closing tag, an opening tag, or text.
const TOKEN =
  /<\?[^]*?\?>|<!--[^]*?-->|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^"'<>/])*)(\/?)>|([^<]+)/y;

/**
 * parseResultXml parses the XML that SPARQL result files use: elements,
 * attributes, text, comments and entities. Anything else throws, so a broken
 * file never reads as an empty result.
 */
export function parseResultXml(source: string): XmlNode {
  const document: XmlNode = { name: "", attrs: {}, text: "", children: [] };
  const open: XmlNode[] = [document];
  const text = source.replace(/^\uFEFF/, "");
  let index = 0;
  while (index < text.length) {
    TOKEN.lastIndex = index;
    const match = TOKEN.exec(text);
    if (!match) throw new Error(`Bad XML at offset ${index}`);
    index = TOKEN.lastIndex;
    const [, closing, opening, attributes, selfClosing, characters] = match;
    const parent = open[open.length - 1];
    if (closing !== undefined) {
      if (open.length === 1 || closing !== parent.name) {
        throw new Error(`Unexpected closing tag: ${closing}`);
      }
      open.pop();
    } else if (opening !== undefined) {
      const node: XmlNode = {
        name: opening,
        attrs: parseAttributes(attributes),
        text: "",
        children: [],
      };
      parent.children.push(node);
      if (selfClosing === "") open.push(node);
    } else if (characters !== undefined) {
      parent.text += decodeEntities(characters);
    }
  }
  if (
    open.length !== 1 ||
    document.children.length !== 1 ||
    document.text.trim() !== ""
  ) {
    throw new Error("XML is not one complete element");
  }
  return document.children[0];
}
