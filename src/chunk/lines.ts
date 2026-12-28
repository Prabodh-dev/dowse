import type { Chunk, Chunker } from './types.js';

export interface ChunkSettings {
  minWords: number;
  maxWords: number;
  overlapWords: number;
  maxChars: number;
}

/**
 * All the chunking numbers, in one place.
 *
 * The embedding models read at most 256 tokens, and the tokenizer is not available to the
 * chunker (keyword-only use has no model), so the sizes are in words and characters. They were
 * chosen by measurement (docs/decisions/0004-embedding-runtime-and-chunks.md): the largest chunks
 * that keep the share of chunks over 256 tokens at or below 2 percent on documentation and 5
 * percent on source code and tests, with the best retrieval among them. The first choice, 150 to
 * 200 words, put 91 percent of the chunks over the limit; the second, 30 to 50 words, was cut
 * for the same reason and turned out smaller than it had to be.
 *
 * The character limit is the one that matters for code and tables, where a word is many tokens.
 * Changing any of the numbers changes `chunker.id`, which makes the next `dowse index` read every
 * file again.
 */
export const CHUNK_SETTINGS: ChunkSettings = {
  /** A chunk is closed at a blank line once it has at least this many words. */
  minWords: 45,
  /** A chunk never grows past this many words, except for one unsplittable line. */
  maxWords: 72,
  /** The next chunk starts with up to this many words of the previous one. */
  overlapWords: 12,
  /** Safety net for text with very long words or no spaces (minified files, some scripts). */
  maxChars: 560,
};

interface Unit {
  /** 1-based line number in the file. */
  line: number;
  text: string;
  words: number;
  blank: boolean;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}

/** Splits one over-long line into pieces that respect the word and character limits. */
export function splitLongLine(text: string, settings: ChunkSettings): string[] {
  const pieces: string[] = [];
  const words = text.trim().split(/\s+/);
  for (let i = 0; i < words.length; i += settings.maxWords) {
    let piece = words.slice(i, i + settings.maxWords).join(' ');
    while (piece.length > settings.maxChars) {
      let cut = piece.lastIndexOf(' ', settings.maxChars);
      if (cut < settings.maxChars / 2) cut = settings.maxChars;
      // Do not cut a surrogate pair in half.
      const code = piece.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
      pieces.push(piece.slice(0, cut).trim());
      piece = piece.slice(cut).trim();
    }
    if (piece !== '') pieces.push(piece);
  }
  return pieces;
}

function toUnits(text: string, settings: ChunkSettings): Unit[] {
  const units: Unit[] = [];
  const lines = text.split('\n');
  lines.forEach((raw, index) => {
    const line = index + 1;
    const words = countWords(raw);
    if (words === 0) {
      units.push({ line, text: '', words: 0, blank: true });
    } else if (words > settings.maxWords || raw.length > settings.maxChars) {
      for (const piece of splitLongLine(raw, settings)) {
        units.push({ line, text: piece, words: countWords(piece), blank: false });
      }
    } else {
      units.push({ line, text: raw.trimEnd(), words, blank: false });
    }
  });
  return units;
}

/** A piece of text that the packer never cuts: a line, or a sentence of a document. */
export interface PackUnit {
  text: string;
  words: number;
  /** A paragraph break. It takes no space in a chunk and is where a chunk is closed first. */
  blank: boolean;
}

/**
 * Decides which units go together: the first and last unit of each chunk. A chunk is closed at a
 * blank unit (a paragraph break) once it is big enough, or just before a unit that would push it
 * past the maximum. Each next chunk starts again a few words back, so that a sentence that sits
 * on the border is in both. This is the whole chunking rule; `LineChunker` applies it to the
 * lines of a text file and `chunkSections` to the sentences of a document.
 */
export function packUnits(
  units: readonly PackUnit[],
  settings: ChunkSettings,
): { start: number; last: number }[] {
  const { minWords, maxWords, overlapWords, maxChars } = settings;
  const ranges: { start: number; last: number }[] = [];
  const n = units.length;
  let i = 0;
  while (i < n) {
    while (i < n && units[i]?.blank) i++;
    if (i >= n) break;
    const start = i;
    let words = 0;
    let chars = 0;
    let j = i;
    while (j < n) {
      const u = units[j];
      if (!u) break;
      if (words >= minWords && u.blank) break;
      if (words >= minWords && words + u.words > maxWords) break;
      // Words are not enough for text without spaces, so the size in characters is capped too.
      if (j > start && chars + u.text.length + 1 > maxChars) break;
      words += u.words;
      chars += u.text.length + 1;
      j++;
    }
    let last = j - 1;
    while (last > start && units[last]?.blank) last--;
    ranges.push({ start, last });
    if (!units.slice(j).some((u) => !u.blank)) break;
    // Walk back from j to repeat a little of this chunk at the start of the next one.
    let k = j;
    let overlap = 0;
    while (k > start + 1) {
      const prev = units[k - 1];
      if (!prev || overlap + prev.words > overlapWords || prev.text.length > maxChars / 4) break;
      overlap += prev.words;
      k--;
    }
    i = k;
  }
  return ranges;
}

/**
 * Splits text into chunks of roughly 45 to 72 words along line boundaries (see `packUnits`).
 * Each chunk remembers which lines of the file it came from.
 */
export class LineChunker implements Chunker {
  readonly id: string;

  constructor(private readonly settings: ChunkSettings = CHUNK_SETTINGS) {
    this.id = `lines:${settings.minWords}-${settings.maxWords}-${settings.overlapWords}-${settings.maxChars}`;
  }

  chunk(text: string): Chunk[] {
    const units = toUnits(text, this.settings);
    const chunks: Chunk[] = [];
    for (const { start, last } of packUnits(units, this.settings)) {
      const first = units[start];
      const end = units[last];
      if (!first || !end) break;
      chunks.push({
        ordinal: chunks.length,
        text: units
          .slice(start, last + 1)
          .map((u) => u.text)
          .join('\n'),
        startLine: first.line,
        endLine: end.line,
      });
    }
    return chunks;
  }
}
