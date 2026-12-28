import { chunkSectionsId } from '../chunk/sections.js';
import type { Clock } from '../watch/clock.js';
import { DocumentExtractor } from './documents.js';
import { PlainTextExtractor } from './text.js';
import type { DocumentLimits, Extractor } from './types.js';

export interface ExtractorSet {
  /** In the order they are asked: documents first, plain text for everything else. */
  extractors: readonly Extractor[];
  /** Ends the document worker thread, if one was started. */
  close(): Promise<void>;
}

export interface ExtractorSetOptions {
  limits?: DocumentLimits;
  clock?: Clock;
  workerUrl?: URL;
}

/**
 * The extractors dowse uses. The document extractor starts its worker thread (and with it loads
 * the PDF and Word libraries) on the first PDF or docx it is given, so making this set costs
 * nothing for a run that only meets text files.
 */
export function createDefaultExtractors(options: ExtractorSetOptions = {}): ExtractorSet {
  const documents = new DocumentExtractor({
    chunkerId: chunkSectionsId(),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.workerUrl ? { workerUrl: options.workerUrl } : {}),
  });
  return {
    extractors: [documents, new PlainTextExtractor()],
    close: () => documents.close(),
  };
}
