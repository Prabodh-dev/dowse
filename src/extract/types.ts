export type ExtractSkipReason =
  | 'binary'
  | 'invalidUtf8'
  | 'unsupported'
  /** A PDF with pages but no text layer: a scan or a picture. There is no OCR. */
  | 'scanned'
  /** A document that holds no text at all. */
  | 'noText'
  | 'passwordProtected'
  | 'corrupt'
  | 'tooManyPages'
  /** A docx that unpacks to more than the limit, or compresses suspiciously well. */
  | 'tooBigWhenUnpacked'
  | 'timedOut';

/** Where a piece of text is in its file. */
export type Location =
  | { kind: 'lines'; startLine: number; endLine: number }
  | { kind: 'page'; page: number }
  | { kind: 'heading'; path: string[] };

/** The text of one page of a PDF, or of one part of a Word document under one heading path. */
export interface DocumentSection {
  location: { kind: 'page'; page: number } | { kind: 'heading'; path: string[] };
  text: string;
}

export type ExtractResult =
  | { kind: 'text'; text: string }
  | { kind: 'document'; sections: DocumentSection[] }
  | { kind: 'skip'; reason: ExtractSkipReason };

/** What a document may cost. A file over a limit is skipped with a reason. */
export interface DocumentLimits {
  /** Most pages of a PDF that are read. More than this and the file is skipped. */
  maxPages: number;
  /** Most bytes the parts of a docx may unpack to. */
  maxUnpackedBytes: number;
  /** A docx entry over 1 MiB that unpacks to more than this many times its packed size is refused. */
  maxCompressionRatio: number;
  /** Time for one document, in milliseconds. */
  timeoutMs: number;
}

export const DEFAULT_DOCUMENT_LIMITS: DocumentLimits = {
  maxPages: 2000,
  maxUnpackedBytes: 200 * 1024 * 1024,
  maxCompressionRatio: 100,
  timeoutMs: 60_000,
};

export interface ExtractInput {
  /** Path relative to the indexed root, with "/" separators. Only the extension is used. */
  relPath: string;
  data: Buffer;
}

/**
 * Turns a file into text. An extractor that does not handle a file returns
 * { kind: 'skip', reason: 'unsupported' }. The answer may come later (document extractors run in
 * a worker thread).
 */
export interface Extractor {
  readonly name: string;
  /**
   * Names the extractor and its settings. When it changes, the files it handles are read again
   * even if their size and time are the same.
   */
  readonly version: string;
  /** True when this extractor takes the file, decided by the name alone. */
  handles(relPath: string): boolean;
  extract(input: ExtractInput): ExtractResult | Promise<ExtractResult>;
}
