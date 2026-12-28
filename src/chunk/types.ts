import type { Location } from '../extract/types.js';

export interface Chunk {
  ordinal: number;
  text: string;
  /**
   * First and last line of the chunk in the file, 1-based and inclusive. A chunk of a document
   * has no lines: both are 0 and `location` says where it is.
   */
  startLine: number;
  endLine: number;
  /** Absent for text files (the lines are the location). */
  location?: Exclude<Location, { kind: 'lines' }>;
}

export interface Chunker {
  /** Names the chunker and its settings. When it changes, files must be chunked again. */
  readonly id: string;
  chunk(text: string): Chunk[];
}
