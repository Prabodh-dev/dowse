export type EmbedKind = 'document' | 'query';

/** Turns text into normalised vectors of one fixed dimension. */
export interface Embedder {
  /** The model key, for example "minilm". */
  readonly modelId: string;
  readonly dtype: string;
  readonly dimension: number;
  /**
   * One unit-length vector per text, in the same order. `kind` matters for models that want a
   * prefix on search queries but not on documents.
   */
  embed(texts: readonly string[], kind?: EmbedKind): Promise<Float32Array[]>;
  close(): Promise<void>;
}

export interface OpenOptions {
  /** 0 embeds in this thread (good for one query); more starts that many worker threads. */
  workers: number;
}

/** Knows which models are installed and opens them. Tests supply their own. */
export interface EmbedderProvider {
  isInstalled(key: string): boolean;
  open(key: string, options: OpenOptions): Promise<Embedder>;
}
