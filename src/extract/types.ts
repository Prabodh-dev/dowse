export type ExtractSkipReason = 'binary' | 'invalidUtf8' | 'unsupported';

export type ExtractResult =
  { kind: 'text'; text: string } | { kind: 'skip'; reason: ExtractSkipReason };

export interface ExtractInput {
  /** Path relative to the indexed root, with "/" separators. Only the extension is used. */
  relPath: string;
  data: Buffer;
}

/**
 * Turns a file into text. A later phase adds extractors for PDF and docx by implementing this
 * interface; an extractor that does not handle a file returns { kind: 'skip', reason: 'unsupported' }.
 */
export interface Extractor {
  readonly name: string;
  extract(input: ExtractInput): ExtractResult;
}
