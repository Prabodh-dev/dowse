// Tokenizing for the onnxruntime prototypes of the runtime measurement. @huggingface/tokenizers is
// a pure JavaScript tokenizer (no native code, no downloads); it reads the tokenizer.json and
// tokenizer_config.json of an installed model.
import { Tokenizer } from '@huggingface/tokenizers';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export class TextTokenizer {
  constructor(tokenizer, maxTokens, padId) {
    this.tokenizer = tokenizer;
    this.maxTokens = maxTokens;
    this.padId = padId;
  }

  /** `folder` holds tokenizer.json and tokenizer_config.json, for example models/minilm/q8. */
  static load(folder, maxTokens) {
    const read = (name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
    const config = read('tokenizer_config.json');
    const tokenizer = new Tokenizer(read('tokenizer.json'), config);
    return new TextTokenizer(
      tokenizer,
      maxTokens,
      tokenizer.token_to_id(config.pad_token ?? '[PAD]') ?? 0,
    );
  }

  /**
   * Token ids of one text with the special tokens added, cut to `maxTokens`. A text that is too
   * long loses its end, and the closing special token stays last.
   */
  encode(text) {
    const ids = this.tokenizer.encode(text, { add_special_tokens: true }).ids;
    if (ids.length <= this.maxTokens) return ids;
    return [...ids.slice(0, this.maxTokens - 1), ids[ids.length - 1]];
  }

  /** Encodes several texts and pads them to the longest one (row-major BigInt64Arrays). */
  batch(texts) {
    const encoded = texts.map((t) => this.encode(t));
    const length = Math.max(1, ...encoded.map((e) => e.length));
    const count = encoded.length;
    const ids = new BigInt64Array(count * length).fill(BigInt(this.padId));
    const attentionMask = new BigInt64Array(count * length);
    encoded.forEach((row, r) => {
      row.forEach((id, c) => {
        ids[r * length + c] = BigInt(id);
        attentionMask[r * length + c] = 1n;
      });
    });
    return { count, length, ids, attentionMask, tokenTypeIds: new BigInt64Array(count * length) };
  }
}
