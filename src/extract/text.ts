import path from 'node:path';
import type { ExtractInput, ExtractResult, Extractor } from './types.js';

const SNIFF_BYTES = 8 * 1024;

/**
 * File types that are known to need a real extractor (added in a later phase) or that are
 * never text. They are reported as unsupported without reading them as text.
 */
const UNSUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.epub',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.webp',
  '.ico',
  '.tif',
  '.tiff',
  '.heic',
  '.psd',
  '.mp3',
  '.wav',
  '.flac',
  '.ogg',
  '.m4a',
  '.mp4',
  '.mkv',
  '.mov',
  '.avi',
  '.webm',
  '.zip',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.tar',
  '.jar',
  '.war',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.o',
  '.a',
  '.class',
  '.pyc',
  '.wasm',
  '.sqlite',
  '.db',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

const decoder = new TextDecoder('utf-8', { fatal: true });

/** True when the first 8 KiB contain a NUL byte, the usual sign of a binary file. */
export function looksBinary(data: Uint8Array): boolean {
  const end = Math.min(data.length, SNIFF_BYTES);
  for (let i = 0; i < end; i++) {
    if (data[i] === 0) return true;
  }
  return false;
}

/**
 * Plain text, markdown and source code. Decided by extension for the types that are known not
 * to be text, and by looking at the content for everything else (so files without an
 * extension, such as README or Makefile, work). Strict UTF-8: a file that is not valid
 * UTF-8 is skipped rather than indexed with garbled characters. A leading BOM is removed and
 * CRLF or CR line endings become LF so line numbers match what an editor shows.
 */
export class PlainTextExtractor implements Extractor {
  readonly name = 'plain-text';

  extract({ relPath, data }: ExtractInput): ExtractResult {
    if (UNSUPPORTED_EXTENSIONS.has(path.posix.extname(relPath).toLowerCase())) {
      return { kind: 'skip', reason: 'unsupported' };
    }
    if (looksBinary(data)) return { kind: 'skip', reason: 'binary' };
    let text: string;
    try {
      text = decoder.decode(data); // also removes a leading BOM
    } catch {
      return { kind: 'skip', reason: 'invalidUtf8' };
    }
    return { kind: 'text', text: text.replace(/\r\n?/g, '\n') };
  }
}

export const defaultExtractors: readonly Extractor[] = [new PlainTextExtractor()];

/** Asks each extractor in turn; the first one that does not say "unsupported" wins. */
export function extractText(extractors: readonly Extractor[], input: ExtractInput): ExtractResult {
  let last: ExtractResult = { kind: 'skip', reason: 'unsupported' };
  for (const extractor of extractors) {
    const result = extractor.extract(input);
    if (result.kind === 'text' || result.reason !== 'unsupported') return result;
    last = result;
  }
  return last;
}
