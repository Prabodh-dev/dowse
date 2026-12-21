import { describe, expect, it } from 'vitest';
import { CHUNK_SETTINGS, LineChunker } from '../src/chunk/lines.js';

const words = (n: number, prefix = 'w'): string =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
const wc = (s: string): number => s.split(/\s+/).filter(Boolean).length;

describe('LineChunker', () => {
  const chunker = new LineChunker();

  it('returns nothing for empty or blank input', () => {
    expect(chunker.chunk('')).toEqual([]);
    expect(chunker.chunk('\n\n   \n')).toEqual([]);
  });

  it('keeps a short text in one chunk with its line range', () => {
    const chunks = chunker.chunk('one\ntwo\n\nthree');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      ordinal: 0,
      startLine: 1,
      endLine: 4,
      text: 'one\ntwo\n\nthree',
    });
  });

  it('ignores blank lines at the start and the end', () => {
    const chunks = chunker.chunk('\n\nhello\nworld\n\n\n');
    expect(chunks).toEqual([{ ordinal: 0, text: 'hello\nworld', startLine: 3, endLine: 4 }]);
  });

  it('splits long text into chunks within the word limits', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line${i} ${words(9, `l${i}_`)}`);
    const chunks = chunker.chunk(lines.join('\n'));
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks.slice(0, -1)) {
      expect(wc(c.text)).toBeGreaterThanOrEqual(
        CHUNK_SETTINGS.minWords - CHUNK_SETTINGS.overlapWords,
      );
      expect(wc(c.text)).toBeLessThanOrEqual(CHUNK_SETTINGS.maxWords + CHUNK_SETTINGS.overlapWords);
    }
  });

  it('records line ranges that match the text and stay in order', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `row${i} ${words(8, `r${i}_`)}`);
    const chunks = chunker.chunk(lines.join('\n'));
    for (const c of chunks) {
      const expected = lines.slice(c.startLine - 1, c.endLine).join('\n');
      expect(c.text).toBe(expected);
      expect(c.endLine).toBeGreaterThanOrEqual(c.startLine);
    }
    chunks.forEach((c, i) => {
      expect(c.ordinal).toBe(i);
      if (i > 0) expect(c.startLine).toBeGreaterThan(chunks[i - 1]?.startLine ?? 0);
    });
    expect(chunks[0]?.startLine).toBe(1);
    expect(chunks.at(-1)?.endLine).toBe(120);
  });

  it('repeats a little of the previous chunk (overlap) and covers every line', () => {
    const lines = Array.from({ length: 150 }, (_, i) => `k${i} a b c d e f g h i`);
    const chunks = chunker.chunk(lines.join('\n'));
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1];
      const cur = chunks[i];
      expect(cur && prev && cur.startLine <= prev.endLine).toBe(true);
    }
    const covered = new Set<number>();
    for (const c of chunks) for (let l = c.startLine; l <= c.endLine; l++) covered.add(l);
    expect(covered.size).toBe(150);
  });

  it('closes a chunk at a paragraph break once it is big enough', () => {
    // Four lines of nine words: 36 words, over the minimum of 30 and under the maximum of 50.
    const para1 = Array.from({ length: 4 }, (_, i) => words(9, `a${i}_`)).join('\n');
    const para2 = words(30, 'b');
    const chunks = chunker.chunk(`${para1}\n\n${para2}`);
    expect(chunks[0]?.endLine).toBe(4);
    expect(chunks[1]?.text).toContain('b0');
  });

  it('splits one huge line and keeps its line number', () => {
    const chunks = chunker.chunk(`${words(900)}\nafter`);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks[0]?.startLine).toBe(1);
    expect(chunks[0]?.endLine).toBe(1);
    expect(chunks.at(-1)?.endLine).toBe(2);
  });

  it('splits a long line without spaces by characters', () => {
    const chunks = chunker.chunk('x'.repeat(10_000));
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(CHUNK_SETTINGS.maxChars);
    expect(chunks.map((c) => c.text).join('')).toBe('x'.repeat(10_000));
  });

  it('never terminates early or loops on odd input', () => {
    const odd = ['\n'.repeat(500), 'a\n'.repeat(3000), ('word '.repeat(50) + '\n\n').repeat(40)];
    for (const text of odd) {
      const chunks = chunker.chunk(text);
      expect(chunks.length).toBeLessThan(5000);
    }
  });
});
