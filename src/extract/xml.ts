/**
 * A very small XML reader for the parts of a Word file that carry text.
 *
 * It is not a general XML parser. It turns a string into a flat list of events (an element
 * opens, an element closes, text) and nothing more: no schema, no namespaces (a name is its
 * local part, so `w:p` is `p`), and no entities other than the five predefined ones and numeric
 * character references. A DOCTYPE is skipped, never read, so a document cannot define entities
 * (no external entities, no expansion bombs). Processing instructions and comments are skipped.
 */
export type XmlEvent =
  | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: 'close'; name: string }
  | { type: 'text'; text: string };

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** `w:p` becomes `p`. */
function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1];
    if (name === undefined || name.startsWith('xmlns')) continue;
    attrs[localName(name)] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/** Index of the `>` that ends a tag starting at `from`, skipping quoted attribute values. */
function tagEnd(xml: string, from: number): number {
  let quote = '';
  for (let i = from; i < xml.length; i++) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  return -1;
}

export class XmlError extends Error {}

export function* readXml(xml: string, maxDepth = 256): Generator<XmlEvent> {
  let i = 0;
  let depth = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      const rest = xml.slice(i);
      if (rest.trim() !== '') yield { type: 'text', text: decodeEntities(rest) };
      return;
    }
    if (lt > i) yield { type: 'text', text: decodeEntities(xml.slice(i, lt)) };
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) throw new XmlError('unterminated comment');
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) throw new XmlError('unterminated CDATA section');
      yield { type: 'text', text: xml.slice(lt + 9, end) };
      i = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) throw new XmlError('unterminated processing instruction');
      i = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      // A DOCTYPE. Skipped whole, including an internal subset in square brackets.
      let level = 0;
      let j = lt + 2;
      for (; j < n; j++) {
        const c = xml[j];
        if (c === '[') level++;
        else if (c === ']') level--;
        else if (c === '>' && level <= 0) break;
      }
      if (j >= n) throw new XmlError('unterminated declaration');
      i = j + 1;
    } else if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) throw new XmlError('unterminated closing tag');
      depth--;
      yield { type: 'close', name: localName(xml.slice(lt + 2, end).trim()) };
      i = end + 1;
    } else {
      const end = tagEnd(xml, lt + 1);
      if (end === -1) throw new XmlError('unterminated tag');
      let inner = xml.slice(lt + 1, end);
      const selfClosing = inner.endsWith('/');
      if (selfClosing) inner = inner.slice(0, -1);
      const space = inner.search(/\s/);
      const rawName = space === -1 ? inner : inner.slice(0, space);
      if (rawName === '') throw new XmlError('a tag without a name');
      const name = localName(rawName);
      const attrs = space === -1 ? {} : parseAttributes(inner.slice(space));
      if (!selfClosing) {
        depth++;
        if (depth > maxDepth) throw new XmlError('elements are nested too deeply');
      }
      yield { type: 'open', name, attrs, selfClosing };
      if (selfClosing) yield { type: 'close', name };
      i = end + 1;
    }
  }
}
