// Builds chunk text by recombining sentences of real chunks, so the vocabulary and the word
// frequencies stay those of the real corpus while no chunk repeats another.
import { rng as seeded } from './rng.mjs';

const SENTENCE_END = /(?<=[.!?])\s+(?=["'([]?[A-Z0-9])/;

/** Splits text into sentences on ". " (and ! and ?) followed by a capital letter or a digit. */
export function splitSentences(text) {
  return text
    .split(/\n{2,}/)
    .flatMap((paragraph) => paragraph.replace(/\s+/g, ' ').trim().split(SENTENCE_END))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

/** Every sentence of the real chunks that is long enough to be a sentence and short enough to recombine. */
export function sentencePool(chunkTexts, { minWords = 4, maxWords = 60 } = {}) {
  const pool = [];
  for (const text of chunkTexts) {
    for (const sentence of splitSentences(text)) {
      const n = wordCount(sentence);
      if (n >= minWords && n <= maxWords) pool.push(sentence);
    }
  }
  return pool;
}

/**
 * `count` chunk texts of 45 to 72 words (the size of the real chunks), each made of sentences
 * drawn at random from the pool. No text is equal to another or to one of the real chunks.
 * The same seed always gives the same texts.
 */
export function buildTexts({ pool, count, seed, realChunks = [], minWords = 45, maxWords = 72 }) {
  if (pool.length < 10) throw new Error('the sentence pool is too small to recombine');
  const next = seeded(seed);
  const forbidden = new Set(realChunks.map((t) => t.replace(/\s+/g, ' ').trim()));
  const seen = new Set();
  const texts = [];
  while (texts.length < count) {
    const target = minWords + Math.floor(next() * (maxWords - minWords + 1));
    const parts = [];
    let words = 0;
    while (words < target) {
      const sentence = pool[Math.floor(next() * pool.length)];
      parts.push(sentence);
      words += wordCount(sentence);
    }
    const text = parts.join(' ');
    if (seen.has(text) || forbidden.has(text)) continue;
    seen.add(text);
    texts.push(text);
  }
  return texts;
}
