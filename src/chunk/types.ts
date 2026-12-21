export interface Chunk {
  ordinal: number;
  text: string;
  /** First and last line of the chunk in the file, 1-based and inclusive. */
  startLine: number;
  endLine: number;
}

export interface Chunker {
  /** Names the chunker and its settings. When it changes, files must be chunked again. */
  readonly id: string;
  chunk(text: string): Chunk[];
}
