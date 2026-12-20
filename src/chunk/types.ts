export interface Chunk {
  ordinal: number;
  text: string;
  /** First and last line of the chunk in the file, 1-based and inclusive. */
  startLine: number;
  endLine: number;
}

export interface Chunker {
  chunk(text: string): Chunk[];
}
