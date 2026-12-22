// Counts the tokens of a text with a model's own tokenizer, no truncation. Shared by
// token-stats.mjs and run.mjs.
import { AutoTokenizer, env } from '@huggingface/transformers';
import path from 'node:path';

/** @param {string} modelFolder an installed model, for example $DOWSE_HOME/models/minilm/q8 */
export async function loadTokenCounter(modelFolder) {
  env.allowRemoteModels = false;
  env.localModelPath = path.dirname(path.resolve(modelFolder)) + path.sep;
  const tokenizer = await AutoTokenizer.from_pretrained(path.basename(modelFolder), {
    local_files_only: true,
  });
  return (text) => tokenizer.encode(text, { add_special_tokens: true }).length;
}

/** Parses "min,max,overlap,chars" into chunker settings. */
export function parseChunkSettings(text) {
  const [minWords, maxWords, overlapWords, maxChars] = text.split(',').map(Number);
  if ([minWords, maxWords, overlapWords, maxChars].some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new Error(`chunk settings must be "min,max,overlap,chars" with whole numbers: '${text}'`);
  }
  return { minWords, maxWords, overlapWords, maxChars };
}
