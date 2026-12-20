import { describe, expect, it } from 'vitest';
import {
  PlainTextExtractor,
  defaultExtractors,
  extractText,
  looksBinary,
} from '../src/extract/text.js';

const ex = new PlainTextExtractor();
const run = (relPath: string, data: Buffer) => ex.extract({ relPath, data });

describe('PlainTextExtractor', () => {
  it('reads plain text, markdown and source code', () => {
    expect(run('a.md', Buffer.from('# Title\n\nbody'))).toEqual({
      kind: 'text',
      text: '# Title\n\nbody',
    });
    expect(run('src/x.ts', Buffer.from('export const a = 1;\n')).kind).toBe('text');
  });

  it('reads files with no extension by looking at the content', () => {
    expect(run('Makefile', Buffer.from('all:\n\techo hi\n')).kind).toBe('text');
    expect(run('LICENSE', Buffer.from('MIT')).kind).toBe('text');
  });

  it('strips a UTF-8 BOM', () => {
    const data = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')]);
    expect(run('a.txt', data)).toEqual({ kind: 'text', text: 'hello' });
  });

  it('turns CRLF and CR line endings into LF', () => {
    expect(run('a.txt', Buffer.from('one\r\ntwo\rthree\n'))).toEqual({
      kind: 'text',
      text: 'one\ntwo\nthree\n',
    });
  });

  it('skips files with a NUL byte as binary', () => {
    expect(run('a.dat', Buffer.from([0x61, 0x00, 0x62]))).toEqual({
      kind: 'skip',
      reason: 'binary',
    });
  });

  it('only looks at the first 8 KiB for NUL bytes', () => {
    const data = Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0x00])]);
    expect(looksBinary(data)).toBe(false);
  });

  it('skips invalid UTF-8', () => {
    expect(run('a.txt', Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x20]))).toEqual({
      kind: 'skip',
      reason: 'invalidUtf8',
    });
  });

  it('reports document and image types as unsupported for now', () => {
    for (const name of ['a.pdf', 'b.docx', 'c.PNG', 'd.zip']) {
      expect(run(name, Buffer.from('text-like content'))).toEqual({
        kind: 'skip',
        reason: 'unsupported',
      });
    }
  });

  it('keeps non-ASCII text intact', () => {
    expect(run('a.txt', Buffer.from('naïve café 日本語 😀', 'utf8'))).toEqual({
      kind: 'text',
      text: 'naïve café 日本語 😀',
    });
  });
});

describe('extractText', () => {
  it('uses the first extractor that handles the file', () => {
    const result = extractText(defaultExtractors, { relPath: 'a.txt', data: Buffer.from('hi') });
    expect(result).toEqual({ kind: 'text', text: 'hi' });
  });

  it('says unsupported when no extractor is given', () => {
    expect(extractText([], { relPath: 'a.txt', data: Buffer.from('hi') })).toEqual({
      kind: 'skip',
      reason: 'unsupported',
    });
  });
});
