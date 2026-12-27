const SNIPPET_CHARS = 200;

/** The start of a chunk, used as the snippet of a hit that has no matched words. */
export function chunkSnippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS).trimEnd()}…` : flat;
}

/**
 * Prepares a snippet for the terminal: control characters become spaces (so file contents cannot
 * move the cursor or change colours), whitespace is collapsed, and the match markers become
 * [brackets], or bold when printing to a terminal.
 */
export function formatSnippet(raw: string, color: boolean): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000\u0003-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const open = color ? '\u001b[1m' : '[';
  const close = color ? '\u001b[0m' : ']';
  return cleaned.replaceAll('\u0001', open).replaceAll('\u0002', close);
}
