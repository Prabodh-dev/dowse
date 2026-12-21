import type { EmbedKind, Embedder, EmbedderProvider } from './types.js';

/** FNV-1a, 32 bit. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * A deterministic stand-in for tests. Each word is hashed into one of `dimension` buckets, so
 * texts that share words get similar vectors. It needs no model and no network.
 */
export class FakeEmbedder implements Embedder {
  readonly dtype = 'fake';
  closed = false;
  calls = 0;

  constructor(
    readonly modelId = 'fake',
    readonly dimension = 16,
  ) {}

  embed(texts: readonly string[], kind?: EmbedKind): Promise<Float32Array[]> {
    void kind;
    this.calls++;
    return Promise.resolve(texts.map((text) => this.one(text)));
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  private one(text: string): Float32Array {
    const vector = new Float32Array(this.dimension);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const h = hash(word);
      vector[h % this.dimension]! += (h >>> 16) & 1 ? 1 : -1;
    }
    let norm = 0;
    for (const x of vector) norm += x * x;
    if (norm === 0) {
      // Text with no words still gets a valid unit vector.
      vector[0] = 1;
      return vector;
    }
    norm = Math.sqrt(norm);
    for (let i = 0; i < vector.length; i++) vector[i]! /= norm;
    return vector;
  }
}

/** A provider whose models are always "installed" (or only the listed ones). */
export function fakeProvider(installed?: readonly string[]): EmbedderProvider & {
  opened: FakeEmbedder[];
} {
  const opened: FakeEmbedder[] = [];
  return {
    opened,
    isInstalled: (key) => installed === undefined || installed.includes(key),
    open: (key) => {
      const embedder = new FakeEmbedder(key);
      opened.push(embedder);
      return Promise.resolve(embedder);
    },
  };
}
