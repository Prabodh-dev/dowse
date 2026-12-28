import type { DocumentSection } from '../extract/types.js';
import {
  CHUNK_SETTINGS,
  countWords,
  packUnits,
  splitLongLine,
  type ChunkSettings,
  type PackUnit,
} from './lines.js';
import type { Chunk } from './types.js';

/**
 * Chunks for documents. The size rule is the one of text files (`packUnits`, the same numbers),
 * with two differences that documents need:
 *
 * - The pieces that are never cut are sentences, not lines (a PDF or a Word file has no lines
 *   that mean anything), so a chunk ends at the end of a sentence unless a single sentence is
 *   longer than the limits. Only then is it cut, at a word.
 * - Every page of a PDF, and every part of a Word document under one heading path, is chunked
 *   on its own. A chunk never spans two pages or two headings. It may span two paragraphs.
 *   A sentence that runs over a page break is therefore cut at the break; that is the price of
 *   knowing exactly which page a hit is on.
 */

/** Ends a sentence: . ! ? or an ellipsis, maybe closing quotes or brackets, then a space and a new start. */
const SENTENCE_BREAK = /(?<=[.!?…]["'”’)\]]?)\s+(?=["'“‘([]?[\p{Lu}\p{N}])/u;

export function sentencesOf(paragraph: string): string[] {
  return paragraph
    .split(SENTENCE_BREAK)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

interface SentenceUnit extends PackUnit {
  /** What goes between the previous unit's text and this one when a chunk is written out. */
  joiner: string;
}

function unitsOf(text: string, settings: ChunkSettings): SentenceUnit[] {
  const units: SentenceUnit[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    if (units.length > 0) units.push({ text: '', words: 0, blank: true, joiner: '' });
    let firstOfParagraph = true;
    for (const sentence of sentencesOf(line)) {
      const long = countWords(sentence) > settings.maxWords || sentence.length > settings.maxChars;
      for (const piece of long ? splitLongLine(sentence, settings) : [sentence]) {
        units.push({
          text: piece,
          words: countWords(piece),
          blank: false,
          joiner: firstOfParagraph ? '\n' : ' ',
        });
        firstOfParagraph = false;
      }
    }
  }
  return units;
}

export function chunkSections(
  sections: readonly DocumentSection[],
  settings: ChunkSettings = CHUNK_SETTINGS,
): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of sections) {
    const units = unitsOf(section.text, settings);
    for (const { start, last } of packUnits(units, settings)) {
      let text = '';
      for (let k = start; k <= last; k++) {
        const u = units[k];
        if (!u || u.blank) continue;
        text += text === '' ? u.text : `${u.joiner}${u.text}`;
      }
      if (text.trim() === '') continue;
      chunks.push({
        ordinal: chunks.length,
        text,
        startLine: 0,
        endLine: 0,
        location:
          section.location.kind === 'page'
            ? { kind: 'page', page: section.location.page }
            : { kind: 'heading', path: [...section.location.path] },
      });
    }
  }
  return chunks;
}

/** Names the document chunking and its numbers. It is part of the version of the document extractor. */
export function chunkSectionsId(settings: ChunkSettings = CHUNK_SETTINGS): string {
  return `sections:${settings.minWords}-${settings.maxWords}-${settings.overlapWords}-${settings.maxChars}`;
}
