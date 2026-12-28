import { zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { chunkSections, sentencesOf } from '../src/chunk/sections.js';
import { extractDocx } from '../src/extract/docx.js';
import { DocumentExtractor } from '../src/extract/documents.js';
import { extractPdf, joinWrappedLines } from '../src/extract/pdf.js';
import {
  DEFAULT_DOCUMENT_LIMITS,
  type DocumentLimits,
  type DocumentSection,
  type ExtractResult,
} from '../src/extract/types.js';
import { readXml } from '../src/extract/xml.js';
import { cleanupTempDirs } from './helpers.js';
import { FakeClock, eventually } from './watch-helpers.js';
import { check, documentFixtures, fixture, readExpected, words } from './documents-helpers.js';

afterEach(cleanupTempDirs);

const LIMITS = DEFAULT_DOCUMENT_LIMITS;
const textOf = (r: ExtractResult): string =>
  r.kind === 'document' ? r.sections.map((s) => s.text).join('\n') : '';
const sections = (r: ExtractResult): DocumentSection[] => (r.kind === 'document' ? r.sections : []);

describe('the document fixtures, against their expected words', () => {
  for (const name of documentFixtures('.pdf').filter((n) => readOptional(n))) {
    it(`reads ${name}`, async () => {
      const result = await extractPdf(new Uint8Array(fixture(name)), LIMITS);
      const expected = readExpected(name);
      if (expected.noText) {
        expect(result).toEqual({ kind: 'skip', reason: 'scanned' });
        return;
      }
      const found = check(textOf(result), expected);
      expect(found.missing).toEqual([]);
      expect(found.forbidden).toEqual([]);
    });
  }
  for (const name of documentFixtures('.docx').filter((n) => readOptional(n))) {
    it(`reads ${name}`, () => {
      const result = extractDocx(new Uint8Array(fixture(name)), LIMITS);
      const found = check(textOf(result), readExpected(name));
      expect(found.missing).toEqual([]);
      expect(found.forbidden).toEqual([]);
    });
  }
});

/** Fixtures that come with an .expected.txt (the encrypted ones do not). */
function readOptional(name: string): boolean {
  try {
    readExpected(name);
    return true;
  } catch {
    return false;
  }
}

describe('PDF', () => {
  it('gives one section per page, with the page number', async () => {
    const result = await extractPdf(new Uint8Array(fixture('article.pdf')), LIMITS);
    expect(sections(result).map((s) => s.location)).toEqual([
      { kind: 'page', page: 1 },
      { kind: 'page', page: 2 },
    ]);
    expect(sections(result)[1]?.text).toContain('Restoring a marsh');
    expect(sections(result)[0]?.text).not.toContain('Restoring a marsh');
  });

  it('reads all 60 pages of the long one, each under its own number', async () => {
    const result = await extractPdf(new Uint8Array(fixture('long.pdf')), LIMITS);
    const all = sections(result);
    expect(all).toHaveLength(60);
    expect(all[29]?.location).toEqual({ kind: 'page', page: 30 });
    expect(all[29]?.text).toContain('waypoint30');
    expect(all[29]?.text).not.toContain('waypoint31');
  });

  it('skips a page count over the limit before reading any page', async () => {
    const result = await extractPdf(new Uint8Array(fixture('long.pdf')), {
      ...LIMITS,
      maxPages: 59,
    });
    expect(result).toEqual({ kind: 'skip', reason: 'tooManyPages' });
    const exactly = await extractPdf(new Uint8Array(fixture('long.pdf')), {
      ...LIMITS,
      maxPages: 60,
    });
    expect(exactly.kind).toBe('document');
  });

  it('skips a scanned page as scanned and a protected file as password protected', async () => {
    expect(await extractPdf(new Uint8Array(fixture('scanned.pdf')), LIMITS)).toEqual({
      kind: 'skip',
      reason: 'scanned',
    });
    expect(await extractPdf(new Uint8Array(fixture('encrypted.pdf')), LIMITS)).toEqual({
      kind: 'skip',
      reason: 'passwordProtected',
    });
  });

  it('skips files that are not PDFs, and PDFs cut short, as corrupt', async () => {
    const data = fixture('report.pdf');
    for (const bad of [Buffer.from('not a pdf at all'), data.subarray(0, 600), Buffer.alloc(0)]) {
      expect(await extractPdf(new Uint8Array(bad), LIMITS)).toEqual({
        kind: 'skip',
        reason: 'corrupt',
      });
    }
  });

  it('joins lines that only wrap and keeps paragraphs and table rows apart', () => {
    const page = [
      'The cooperative carried more passengers across the estuary this year than in',
      'any earlier year. Ridership rose because the new timetable added an early',
      'crossing for market traders.',
      '2. Crossings by quarter',
      'Quarter Crossings Passengers Cancelled',
      'Winter 1840 23100 31',
    ].join('\n');
    expect(joinWrappedLines(page).split('\n')).toEqual([
      'The cooperative carried more passengers across the estuary this year than in any earlier year. Ridership rose because the new timetable added an early crossing for market traders.',
      '2. Crossings by quarter',
      'Quarter Crossings Passengers Cancelled',
      'Winter 1840 23100 31',
    ]);
    expect(joinWrappedLines('')).toBe('');
    expect(joinWrappedLines('\n  \n')).toBe('');
  });
});

describe('docx', () => {
  it('gives the heading path of every part', () => {
    const result = extractDocx(new Uint8Array(fixture('headings.docx')), LIMITS);
    const paths = sections(result).map((s) =>
      s.location.kind === 'heading' ? s.location.path : null,
    );
    expect(paths).toEqual([
      [], // the title, before any heading
      ['Introduction'],
      ['Introduction', 'Scope'],
      ['Budget'],
      ['Budget', 'Q2'],
      ['Budget', 'Q3'],
    ]);
    const scope = sections(result)[2];
    expect(scope?.text).toContain('does not cover the boathouse');
    expect(scope?.text).toContain('Repaint the railings in marine grey');
  });

  it('keeps table rows together and leaves out deleted text and comments', () => {
    const table = textOf(extractDocx(new Uint8Array(fixture('table.docx')), LIMITS));
    expect(table).toContain('First | 4.2 | 0.6 | Ines');
    const tracked = textOf(extractDocx(new Uint8Array(fixture('tracked.docx')), LIMITS));
    expect(tracked).toContain('repair the copper roof of the cellar');
    expect(tracked).not.toMatch(/slate|scrap|double check/);
  });

  it('puts a footnote in the part that refers to it, and the header and footer last', () => {
    const result = extractDocx(new Uint8Array(fixture('notes.docx')), LIMITS);
    const all = sections(result);
    expect(all[0]?.text).toContain('copper kettle was a gift');
    expect(all[0]?.text).toContain('Records of the second winter');
    const last = all[all.length - 1];
    expect(last?.location).toEqual({ kind: 'heading', path: [] });
    expect(last?.text).toContain('Tower Kitchen Journal');
    expect(last?.text).toContain('Kept by the Fenwick volunteers');
  });

  it('skips an encrypted container as password protected, and other files as corrupt', () => {
    expect(extractDocx(new Uint8Array(fixture('protected.docx')), LIMITS)).toEqual({
      kind: 'skip',
      reason: 'passwordProtected',
    });
    expect(extractDocx(new Uint8Array(Buffer.from('plain text')), LIMITS)).toEqual({
      kind: 'skip',
      reason: 'corrupt',
    });
    expect(extractDocx(new Uint8Array(fixture('headings.docx').subarray(0, 700)), LIMITS)).toEqual({
      kind: 'skip',
      reason: 'corrupt',
    });
    // A zip that is not a Word document.
    const other = zipSync({ 'readme.txt': new TextEncoder().encode('hello') });
    expect(extractDocx(other, LIMITS)).toEqual({ kind: 'skip', reason: 'corrupt' });
  });

  it('skips a document without text', () => {
    const empty = docxWith('<w:p><w:r><w:t></w:t></w:r></w:p>');
    expect(extractDocx(empty, LIMITS)).toEqual({ kind: 'skip', reason: 'noText' });
  });
});

function docxWith(body: string, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const enc = new TextEncoder();
  return zipSync({
    'word/document.xml': enc.encode(
      `<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
    ),
    ...extra,
  });
}

describe('the limits that protect against hostile documents', () => {
  const enc = new TextEncoder();

  it('refuses a docx that compresses far better than any real one (a zip bomb)', () => {
    const bomb = zipSync(
      { 'word/document.xml': new Uint8Array(24 * 1024 * 1024).fill(0x41) },
      { level: 9 },
    );
    expect(bomb.length).toBeLessThan(100 * 1024);
    expect(extractDocx(bomb, LIMITS)).toEqual({ kind: 'skip', reason: 'tooBigWhenUnpacked' });
  });

  it('refuses a docx whose parts unpack to more than the limit, however well they compress', () => {
    const noise = new Uint8Array(2 * 1024 * 1024);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const big = zipSync({ 'word/document.xml': noise, 'word/media/a.bin': noise }, { level: 0 });
    const limits: DocumentLimits = { ...LIMITS, maxUnpackedBytes: 3 * 1024 * 1024 };
    expect(extractDocx(big, limits)).toEqual({ kind: 'skip', reason: 'tooBigWhenUnpacked' });
    // The same file is fine under the default limit, as far as size goes (it is not XML).
    expect(extractDocx(big, LIMITS).kind).toBe('skip');
    expect((extractDocx(big, LIMITS) as { reason: string }).reason).not.toBe('tooBigWhenUnpacked');
  });

  it('never unpacks more than the size the archive declares, even when the declaration lies', () => {
    const real = new Uint8Array(8 * 1024 * 1024).fill(0x41);
    const zip = zipSync({ 'word/document.xml': real }, { level: 9 });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // The central directory entry says 2000 bytes; the data is 8 MiB.
    for (let i = zip.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        view.setUint32(view.getUint32(i + 16, true) + 24, 2000, true);
        break;
      }
    }
    // It passes the size checks (2000 bytes declared) and is read as a 2000 byte file of the letter A.
    const result = extractDocx(zip, LIMITS);
    expect(result.kind === 'skip' || textOf(result).length <= 2000).toBe(true);
  });

  it('refuses a flood of entries', () => {
    const files: Record<string, Uint8Array> = { 'word/document.xml': enc.encode('<a/>') };
    for (let i = 0; i < 20_500; i++) files[`f/${i}`] = new Uint8Array(0);
    expect(extractDocx(zipSync(files), LIMITS)).toEqual({ kind: 'skip', reason: 'corrupt' });
  });

  it('refuses an XML part that nests elements too deeply', () => {
    const deep = '<w:p>'.repeat(2000) + '</w:p>'.repeat(2000);
    expect(extractDocx(docxWith(deep), LIMITS)).toEqual({ kind: 'skip', reason: 'corrupt' });
  });

  it('never reads an entity that the document defines', () => {
    const xml =
      '<!DOCTYPE d [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>x&b;y&amp;z</w:t></w:r></w:p></w:body></w:document>';
    const events = [...readXml(xml)];
    const text = events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    expect(text).toBe('x&b;y&z'); // &b; stays as it is: it is not expanded
  });
});

describe('the worker that runs the readers', () => {
  const crashing = new URL('./fixtures/crashing-worker.mjs', import.meta.url);
  const silent = new URL('./fixtures/silent-worker.mjs', import.meta.url);
  const open: DocumentExtractor[] = [];
  afterEach(async () => {
    for (const e of open.splice(0)) await e.close();
  });
  const make = (options: ConstructorParameters<typeof DocumentExtractor>[0] = {}) => {
    const e = new DocumentExtractor(options);
    open.push(e);
    return e;
  };

  it('reads documents in a worker thread, one after the other, with one worker', async () => {
    const extractor = make();
    expect(extractor.workersStarted).toBe(0);
    const [a, b, c] = await Promise.all([
      extractor.extract({ relPath: 'a.pdf', data: fixture('report.pdf') }),
      extractor.extract({ relPath: 'b.docx', data: fixture('headings.docx') }),
      extractor.extract({ relPath: 'c.pdf', data: fixture('scanned.pdf') }),
    ]);
    expect(a.kind).toBe('document');
    expect(b.kind).toBe('document');
    expect(c).toEqual({ kind: 'skip', reason: 'scanned' });
    expect(extractor.workersStarted).toBe(1);
  });

  it('ends a document that takes too long, with the injected clock, and starts a fresh worker', async () => {
    const clock = new FakeClock();
    const extractor = make({ workerUrl: silent, clock, limits: { ...LIMITS, timeoutMs: 60_000 } });
    const pending = extractor.extract({ relPath: 'slow.pdf', data: fixture('report.pdf') });
    let done = false;
    void pending.then(() => (done = true));
    await eventually(() => clock.pending > 0, 5000, 'the time limit of the document');
    clock.advance(59_999);
    await Promise.resolve();
    expect(done).toBe(false);
    clock.advance(1);
    expect(await pending).toEqual({ kind: 'skip', reason: 'timedOut' });
    // The next document gets a new worker, not the stuck one.
    const next = extractor.extract({ relPath: 'next.pdf', data: fixture('report.pdf') });
    await eventually(() => clock.pending > 0, 5000, 'the time limit of the next document');
    clock.advance(60_000);
    expect(await next).toEqual({ kind: 'skip', reason: 'timedOut' });
    expect(extractor.workersStarted).toBe(2);
  });

  it('survives a worker that crashes, and the next document still works', async () => {
    const extractor = make({ workerUrl: crashing });
    expect(await extractor.extract({ relPath: 'a.pdf', data: fixture('report.pdf') })).toEqual({
      kind: 'skip',
      reason: 'corrupt',
    });
    expect(await extractor.extract({ relPath: 'b.pdf', data: fixture('report.pdf') })).toEqual({
      kind: 'skip',
      reason: 'corrupt',
    });
    expect(extractor.workersStarted).toBe(2);
  });

  it('only takes PDF and docx files, and names its version after the chunk settings', () => {
    const a = make({ chunkerId: 'sections:1' });
    const b = make({ chunkerId: 'sections:2' });
    expect(a.handles('x/Report.PDF')).toBe(true);
    expect(a.handles('x/plan.docx')).toBe(true);
    expect(a.handles('x/old.doc')).toBe(false);
    expect(a.handles('x/notes.md')).toBe(false);
    expect(a.version).not.toBe(b.version);
  });
});

describe('chunks of documents', () => {
  const page = (n: number, text: string): DocumentSection => ({
    location: { kind: 'page', page: n },
    text,
  });
  const sentence = (n: number) =>
    `Sentence number ${n} says something short about the harbour tide.`;
  const paragraph = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => sentence(from + i)).join(' ');

  it('splits text into sentences and keeps abbreviations with digits and quotes together', () => {
    expect(sentencesOf('One is here. Two is here! "Three?" Four 4. Five.')).toEqual([
      'One is here.',
      'Two is here!',
      '"Three?"',
      'Four 4.',
      'Five.',
    ]);
    expect(sentencesOf('no capital after this. so it stays together')).toHaveLength(1);
  });

  it('never lets a chunk span two pages, and numbers the chunks in order', () => {
    const chunks = chunkSections([page(1, paragraph(1, 12)), page(2, paragraph(100, 12))]);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
    for (const chunk of chunks) {
      const pageOf = chunk.location?.kind === 'page' ? chunk.location.page : 0;
      const numbers = [...chunk.text.matchAll(/number (\d+)/g)].map((m) => Number(m[1]));
      expect(numbers.length).toBeGreaterThan(0);
      for (const n of numbers) expect(n < 100 ? 1 : 2).toBe(pageOf);
      expect(chunk.startLine).toBe(0);
      expect(chunk.endLine).toBe(0);
    }
  });

  it('ends chunks at the end of a sentence, and repeats a short one at the start of the next', () => {
    const chunks = chunkSections([page(1, paragraph(1, 20))]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.startsWith('Sentence')).toBe(true);
      expect(chunk.text.endsWith('tide.')).toBe(true);
    }
    const last = (chunks[0]?.text ?? '').split('. ').pop() ?? '';
    expect(chunks[1]?.text.startsWith(last.replace(/\.$/, ''))).toBe(true);
  });

  it('may span two paragraphs of one page, and keeps small chunks together', () => {
    const chunks = chunkSections([page(1, `${paragraph(1, 2)}\n${paragraph(3, 2)}`)]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain('\n');
  });

  it('cuts one sentence that is longer than the limits at a word, and keeps the page', () => {
    const long = `${'word '.repeat(200).trim()}.`;
    const chunks = chunkSections([page(7, long)]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.text.split(/\s+/).length).toBeLessThanOrEqual(72 + 12);
      expect(c.location).toEqual({ kind: 'page', page: 7 });
    }
  });

  it('gives chunks the heading path of their section', () => {
    const chunks = chunkSections([
      { location: { kind: 'heading', path: ['Budget', 'Q2'] }, text: 'Budget text here.' },
    ]);
    expect(chunks[0]?.location).toEqual({ kind: 'heading', path: ['Budget', 'Q2'] });
  });

  it('keeps every word of a fixture in some chunk', async () => {
    const result = await extractPdf(new Uint8Array(fixture('report.pdf')), LIMITS);
    const inChunks = new Set(
      words(
        chunkSections(sections(result))
          .map((c) => c.text)
          .join(' '),
      ),
    );
    for (const w of words(textOf(result))) expect(inChunks.has(w)).toBe(true);
  });
});
