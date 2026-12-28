import { DEFAULT_MAX_DOCUMENT_SIZE, DEFAULT_MAX_FILE_SIZE } from '../indexer.js';
import { DEFAULT_DOCUMENT_LIMITS, type DocumentLimits } from '../extract/types.js';
import { UsageError } from '../errors.js';

export const LIMIT_OPTIONS = {
  'max-file-size': { type: 'string' },
  'max-pages': { type: 'string' },
  'doc-timeout': { type: 'string' },
} as const;

/** "500k", "2m", "1048576" -> bytes. */
export function parseSize(text: string): number {
  const match = /^(\d+)\s*(k|kb|kib|m|mb|mib|g|gb|gib)?$/i.exec(text.trim());
  if (!match?.[1]) throw new UsageError(`invalid size '${text}' (try 500k or 2m)`);
  const unit = (match[2] ?? '').toLowerCase()[0];
  const factor = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1;
  const bytes = Number(match[1]) * factor;
  if (bytes <= 0) throw new UsageError(`invalid size '${text}'`);
  return bytes;
}

function wholeNumber(text: string, name: string, min: number, max: number): number {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new UsageError(`${name} must be a whole number from ${min} to ${max}, not '${text}'`);
  }
  return n;
}

export interface IndexLimits {
  maxFileSize: number;
  maxDocumentSize: number;
  limits: DocumentLimits;
}

/**
 * What a file may cost. `--max-file-size` caps every file when it is given. Without it, text
 * files are capped at 1 MiB and PDF and Word files at 50 MiB.
 */
export function parseLimits(values: {
  'max-file-size'?: string | boolean | undefined;
  'max-pages'?: string | boolean | undefined;
  'doc-timeout'?: string | boolean | undefined;
}): IndexLimits {
  const explicit =
    typeof values['max-file-size'] === 'string' ? parseSize(values['max-file-size']) : undefined;
  const pages =
    typeof values['max-pages'] === 'string'
      ? wholeNumber(values['max-pages'], '--max-pages', 1, 1_000_000)
      : DEFAULT_DOCUMENT_LIMITS.maxPages;
  const seconds =
    typeof values['doc-timeout'] === 'string'
      ? wholeNumber(values['doc-timeout'], '--doc-timeout', 1, 3600)
      : DEFAULT_DOCUMENT_LIMITS.timeoutMs / 1000;
  return {
    maxFileSize: explicit ?? DEFAULT_MAX_FILE_SIZE,
    maxDocumentSize: explicit ?? DEFAULT_MAX_DOCUMENT_SIZE,
    limits: { ...DEFAULT_DOCUMENT_LIMITS, maxPages: pages, timeoutMs: seconds * 1000 },
  };
}
