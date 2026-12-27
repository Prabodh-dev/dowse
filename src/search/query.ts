/**
 * Turns what a person typed into a safe FTS5 query.
 *
 * Every word becomes a quoted FTS5 string, so operators and punctuation in the input
 * (AND, NOT, NEAR, -, :, (, ), ^, *) are plain text and can never cause a syntax error.
 * Words are joined by a space, which FTS5 reads as AND (or by OR when `words` is 'any', which
 * matches a passage that has at least one of them). Text in double quotes is a phrase.
 * A bare word that ends in * is a prefix search ("conf*" finds "configuration").
 *
 * Returns null when nothing searchable is left (for example an input of only punctuation).
 */
const MAX_QUERY_CHARS = 1000;
const MAX_TERMS = 32;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export type WordMode = 'all' | 'any';

export function buildFtsQuery(input: string, words: WordMode = 'all'): string | null {
  const text = input.slice(0, MAX_QUERY_CHARS).replace(CONTROL_CHARS, ' ');
  const terms: string[] = [];
  // A quoted phrase (the closing quote is optional) or a run of non-space, non-quote characters.
  const pattern = /"([^"]*)"?|[^\s"]+/g;
  for (const match of text.matchAll(pattern)) {
    if (terms.length >= MAX_TERMS) break;
    const phrase = match[1];
    if (phrase !== undefined) {
      if (HAS_LETTER_OR_DIGIT.test(phrase)) terms.push(`"${phrase.trim()}"`);
      continue;
    }
    const word = match[0];
    const wantsPrefix = word.endsWith('*');
    const bare = wantsPrefix ? word.replace(/\*+$/, '') : word;
    if (!HAS_LETTER_OR_DIGIT.test(bare)) continue;
    terms.push(`"${bare}"${wantsPrefix ? '*' : ''}`);
  }
  return terms.length > 0 ? terms.join(words === 'any' ? ' OR ' : ' ') : null;
}
