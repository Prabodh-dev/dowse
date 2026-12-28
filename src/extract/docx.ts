import { unzipSync, type Unzipped } from 'fflate';
import type { DocumentLimits, DocumentSection, ExtractResult } from './types.js';
import { XmlError, readXml } from './xml.js';

/**
 * Reads the text of a .docx file (a zip of XML parts) without running anything in it.
 *
 * Only these parts are looked at: word/document.xml (the body), the headers and footers, the
 * footnotes and the endnotes, and word/styles.xml (to know which paragraphs are headings).
 * Text of deleted tracked changes and comments is not part of the result; inserted text is.
 * Word has no stable pages, so the location of a piece of text is its heading path, for example
 * "Introduction > Scope".
 */

const ENCRYPTED_CONTAINER = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const MAX_ENTRIES = 20_000;
/** Entries under this size are never judged by their compression ratio. */
const RATIO_FLOOR = 1024 * 1024;

export class DocumentFailure extends Error {
  constructor(
    readonly reason: 'corrupt' | 'passwordProtected' | 'tooBigWhenUnpacked' | 'noText',
    message: string,
  ) {
    super(message);
  }
}

interface ZipEntry {
  name: string;
  compressed: number;
  size: number;
}

/** Lists the entries without inflating anything, and checks the limits against the declared sizes. */
function checkZip(data: Uint8Array, limits: DocumentLimits): ZipEntry[] {
  const entries: ZipEntry[] = [];
  try {
    unzipSync(data, {
      filter: (file) => {
        entries.push({ name: file.name, compressed: file.size, size: file.originalSize });
        if (entries.length > MAX_ENTRIES) throw new DocumentFailure('corrupt', 'too many entries');
        return false;
      },
    });
  } catch (error) {
    if (error instanceof DocumentFailure) throw error;
    throw new DocumentFailure('corrupt', 'the file is not a readable zip archive');
  }
  let total = 0;
  for (const entry of entries) {
    total += entry.size;
    if (
      entry.size > RATIO_FLOOR &&
      entry.size / Math.max(entry.compressed, 1) > limits.maxCompressionRatio
    ) {
      throw new DocumentFailure(
        'tooBigWhenUnpacked',
        `an entry unpacks to ${entry.size} bytes from ${entry.compressed} (a ratio over ${limits.maxCompressionRatio})`,
      );
    }
  }
  if (total > limits.maxUnpackedBytes) {
    throw new DocumentFailure('tooBigWhenUnpacked', `the parts unpack to ${total} bytes`);
  }
  return entries;
}

function inflateParts(data: Uint8Array, wanted: ReadonlySet<string>): Unzipped {
  try {
    return unzipSync(data, { filter: (file) => wanted.has(file.name) });
  } catch {
    throw new DocumentFailure('corrupt', 'a part of the archive could not be unpacked');
  }
}

const decoder = new TextDecoder('utf-8');
const textOf = (parts: Unzipped, name: string): string | undefined => {
  const bytes = parts[name];
  return bytes ? decoder.decode(bytes) : undefined;
};

// ---- styles ---------------------------------------------------------------------------------

interface StyleInfo {
  name: string;
  outline: number | null;
}

function readStyles(xml: string | undefined): Map<string, StyleInfo> {
  const styles = new Map<string, StyleInfo>();
  if (xml === undefined) return styles;
  let current: { id: string; info: StyleInfo } | null = null;
  for (const e of readXml(xml)) {
    if (e.type === 'open') {
      if (e.name === 'style') {
        const id = e.attrs['styleId'];
        current = id ? { id, info: { name: '', outline: null } } : null;
      } else if (current && e.name === 'name') current.info.name = e.attrs['val'] ?? '';
      else if (current && e.name === 'outlineLvl') current.info.outline = Number(e.attrs['val']);
    } else if (e.type === 'close' && e.name === 'style' && current) {
      styles.set(current.id, current.info);
      current = null;
    }
  }
  return styles;
}

/** 1 for the top heading level, 2 for the next, and so on. Null for body text. */
function headingLevel(
  styleId: string | null,
  outline: number | null,
  styles: ReadonlyMap<string, StyleInfo>,
): number | null {
  const fromOutline = (value: number | null): number | null =>
    value !== null && Number.isInteger(value) && value >= 0 && value <= 8 ? value + 1 : null;
  const direct = fromOutline(outline);
  if (direct !== null) return direct;
  if (styleId === null) return null;
  const info = styles.get(styleId);
  const viaStyle = fromOutline(info?.outline ?? null);
  if (viaStyle !== null) return viaStyle;
  const named = /^heading\s*([1-9])$/i.exec(info?.name ?? '') ?? /^heading([1-9])$/i.exec(styleId);
  return named?.[1] ? Number(named[1]) : null;
}

// ---- one part of the document -----------------------------------------------------------------

interface Paragraph {
  text: string;
  level: number | null;
  footnotes: string[];
}

/** Elements whose whole content is left out: deleted text, comments, the unused half of a choice. */
const SKIPPED = new Set([
  'del',
  'moveFrom',
  'Fallback',
  'instrText',
  'delText',
  'commentReference',
]);

/**
 * Paragraphs of a part, in order. A table row becomes one paragraph with its cells joined by " | ".
 * `footnote` and `endnote` parts are read by the caller, one paragraph list per note id.
 */
function readParagraphs(xml: string, styles: ReadonlyMap<string, StyleInfo>): Paragraph[] {
  const out: Paragraph[] = [];
  interface Frame {
    text: string;
    styleId: string | null;
    outline: number | null;
    footnotes: string[];
  }
  const stack: Frame[] = [];
  const rows: string[][][] = []; // a stack of tables: rows of cells
  let cell: string[] | null = null;
  let skipDepth = 0;
  let inText = false;
  const cells: (string[] | null)[] = [];
  const rowStack: string[][] = [];
  const open = (): void => {
    stack.push({ text: '', styleId: null, outline: null, footnotes: [] });
  };
  const closeParagraph = (): void => {
    const frame = stack.pop();
    if (!frame) return;
    const text = frame.text.replace(/[ \t]+/g, ' ').trim();
    if (cell && stack.length === 0 && rowStack.length > 0) {
      if (text !== '') cell.push(text);
      return;
    }
    if (text === '' && frame.footnotes.length === 0) return;
    out.push({
      text,
      level: headingLevel(frame.styleId, frame.outline, styles),
      footnotes: frame.footnotes,
    });
  };
  void rows;
  for (const e of readXml(xml)) {
    if (e.type === 'open') {
      if (skipDepth > 0 || SKIPPED.has(e.name)) {
        if (!e.selfClosing) skipDepth++;
        continue;
      }
      switch (e.name) {
        case 'p':
          open();
          break;
        case 'pStyle':
          if (stack.length > 0) (stack[stack.length - 1] as Frame).styleId = e.attrs['val'] ?? null;
          break;
        case 'outlineLvl':
          if (stack.length > 0) (stack[stack.length - 1] as Frame).outline = Number(e.attrs['val']);
          break;
        case 't':
          inText = true;
          break;
        case 'tab':
        case 'br':
        case 'cr':
          if (stack.length > 0) (stack[stack.length - 1] as Frame).text += ' ';
          break;
        case 'noBreakHyphen':
          if (stack.length > 0) (stack[stack.length - 1] as Frame).text += '-';
          break;
        case 'footnoteReference':
        case 'endnoteReference': {
          const id = e.attrs['id'];
          if (id !== undefined && stack.length > 0) {
            (stack[stack.length - 1] as Frame).footnotes.push(
              `${e.name === 'endnoteReference' ? 'e' : 'f'}${id}`,
            );
          }
          break;
        }
        case 'tr':
          rowStack.push([]);
          break;
        case 'tc':
          cells.push(cell);
          cell = [];
          break;
        default:
          break;
      }
    } else if (e.type === 'close') {
      if (skipDepth > 0) {
        skipDepth--;
        continue;
      }
      switch (e.name) {
        case 't':
          inText = false;
          break;
        case 'p':
          closeParagraph();
          break;
        case 'tc': {
          const text = (cell ?? []).join(' ');
          const row = rowStack[rowStack.length - 1];
          if (row) row.push(text);
          cell = cells.pop() ?? null;
          break;
        }
        case 'tr': {
          const row = rowStack.pop();
          if (row && row.some((c) => c !== '')) {
            const text = row.join(' | ');
            if (cell && rowStack.length > 0) cell.push(text);
            else out.push({ text, level: null, footnotes: [] });
          }
          break;
        }
        default:
          break;
      }
    } else if (inText && stack.length > 0 && skipDepth === 0) {
      (stack[stack.length - 1] as Frame).text += e.text;
    }
  }
  return out;
}

/** Footnote and endnote bodies by `f<id>` / `e<id>`. Separators are left out. */
function readNotes(
  xml: string | undefined,
  prefix: 'f' | 'e',
  styles: ReadonlyMap<string, StyleInfo>,
): Map<string, string> {
  const notes = new Map<string, string>();
  if (xml === undefined) return notes;
  const element = prefix === 'f' ? 'footnote' : 'endnote';
  // Cut the part into its notes, then read each as a list of paragraphs.
  const pattern = new RegExp(
    `<(?:\\w+:)?${element}\\b([^>]*)>([\\s\\S]*?)</(?:\\w+:)?${element}>`,
    'g',
  );
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    if (/w:type\s*=\s*"(separator|continuationSeparator|continuationNotice)"/.test(attrs)) continue;
    const id = /(?:\w+:)?id\s*=\s*"(-?\d+)"/.exec(attrs)?.[1];
    if (id === undefined) continue;
    const text = readParagraphs(`<x>${match[2] ?? ''}</x>`, styles)
      .map((p) => p.text)
      .join(' ')
      .trim();
    if (text !== '') notes.set(`${prefix}${id}`, text);
  }
  return notes;
}

// ---- the whole document -------------------------------------------------------------------------

const REL_HEADER_FOOTER = /\/(header|footer)$/;

function relatedParts(rels: string | undefined): string[] {
  if (rels === undefined) return [];
  const targets: string[] = [];
  for (const e of readXml(rels)) {
    if (e.type !== 'open' || e.name !== 'Relationship') continue;
    const type = e.attrs['Type'] ?? '';
    const target = e.attrs['Target'] ?? '';
    if (REL_HEADER_FOOTER.test(type) && target !== '') {
      targets.push(target.startsWith('/') ? target.slice(1) : `word/${target}`);
    }
  }
  return targets;
}

export function extractDocx(data: Uint8Array, limits: DocumentLimits): ExtractResult {
  try {
    return { kind: 'document', sections: readDocx(data, limits) };
  } catch (error) {
    if (error instanceof DocumentFailure) return { kind: 'skip', reason: error.reason };
    if (error instanceof XmlError) return { kind: 'skip', reason: 'corrupt' };
    throw error;
  }
}

function readDocx(data: Uint8Array, limits: DocumentLimits): DocumentSection[] {
  if (data.length >= 8 && ENCRYPTED_CONTAINER.every((byte, i) => data[i] === byte)) {
    throw new DocumentFailure('passwordProtected', 'an encrypted Word document');
  }
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) {
    throw new DocumentFailure('corrupt', 'not a zip archive');
  }
  const entries = checkZip(data, limits);
  const names = new Set(entries.map((e) => e.name));
  if (!names.has('word/document.xml')) throw new DocumentFailure('corrupt', 'no word/document.xml');

  const wanted = new Set<string>([
    'word/document.xml',
    'word/styles.xml',
    'word/footnotes.xml',
    'word/endnotes.xml',
    'word/_rels/document.xml.rels',
  ]);
  for (const name of names) if (/^word\/(header|footer)\d*\.xml$/.test(name)) wanted.add(name);
  const parts = inflateParts(data, wanted);

  const styles = readStyles(textOf(parts, 'word/styles.xml'));
  const footnotes = readNotes(textOf(parts, 'word/footnotes.xml'), 'f', styles);
  const endnotes = readNotes(textOf(parts, 'word/endnotes.xml'), 'e', styles);
  const notes = new Map([...footnotes, ...endnotes]);

  const body = readParagraphs(textOf(parts, 'word/document.xml') ?? '', styles);

  const sections: DocumentSection[] = [];
  let path: string[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    const text = lines.join('\n').trim();
    if (text !== '') sections.push({ location: { kind: 'heading', path: [...path] }, text });
    lines = [];
  };
  for (const paragraph of body) {
    if (paragraph.level !== null && paragraph.text !== '') {
      flush();
      path = [...path.slice(0, paragraph.level - 1), paragraph.text];
      // A skipped level (a Heading 3 straight after a Heading 1) leaves no empty names in the path.
      path = path.filter((part) => part !== '');
      lines.push(paragraph.text);
    } else if (paragraph.text !== '') {
      lines.push(paragraph.text);
    }
    for (const id of paragraph.footnotes) {
      const note = notes.get(id);
      if (note) lines.push(note);
    }
  }
  flush();

  // Headers and footers belong to no heading. They come last, once each.
  const seen = new Set<string>();
  const extra: string[] = [];
  const related = relatedParts(textOf(parts, 'word/_rels/document.xml.rels'));
  for (const name of [...related, ...[...wanted].filter((n) => /header|footer/.test(n))]) {
    const xml = textOf(parts, name);
    if (xml === undefined) continue;
    const text = readParagraphs(xml, styles)
      .map((p) => p.text)
      .join('\n')
      .trim();
    if (text !== '' && !seen.has(text)) {
      seen.add(text);
      extra.push(text);
    }
  }
  if (extra.length > 0)
    sections.push({ location: { kind: 'heading', path: [] }, text: extra.join('\n') });

  if (sections.length === 0) throw new DocumentFailure('noText', 'the document has no text');
  return sections;
}
