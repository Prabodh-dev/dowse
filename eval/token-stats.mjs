// How many chunks are longer than the model's 256-token limit?
//
//   node eval/token-stats.mjs <model-folder> <folder>...
//
// <model-folder> is an installed model, for example $DOWSE_HOME/models/minilm/q8. Each folder is
// read the way dowse reads it (same crawler, extractor and chunker, from dist/), every chunk is
// tokenized without truncation, and the share above the limit is printed. Run `pnpm build` first.
import { AutoTokenizer, env } from '@huggingface/transformers';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { LineChunker, CHUNK_SETTINGS } from '../dist/chunk/lines.js';
import { walk } from '../dist/crawl/walk.js';
import { defaultExtractors, extractText } from '../dist/extract/text.js';

const [modelFolder, ...folders] = process.argv.slice(2);
if (!modelFolder || folders.length === 0) {
  console.error('usage: node eval/token-stats.mjs <model-folder> <folder>...');
  process.exit(2);
}
env.allowRemoteModels = false;
env.localModelPath = path.dirname(path.resolve(modelFolder)) + path.sep;
const tokenizer = await AutoTokenizer.from_pretrained(path.basename(modelFolder), {
  local_files_only: true,
});
const LIMIT = 256;
// For trying other chunk sizes without editing the source: DOWSE_CHUNK="min,max,overlap,chars".
const override = process.env.DOWSE_CHUNK?.split(',').map(Number);
const settings = override
  ? {
      minWords: override[0],
      maxWords: override[1],
      overlapWords: override[2],
      maxChars: override[3],
    }
  : CHUNK_SETTINGS;
const chunker = new LineChunker(settings);

const report = [];
for (const folder of folders) {
  const root = path.resolve(folder);
  const lengths = [];
  for await (const event of walk({ root, maxFileSize: 1024 * 1024 })) {
    if (event.kind !== 'file') continue;
    const data = await readFile(event.absPath);
    const extracted = extractText(defaultExtractors, { relPath: event.relPath, data });
    if (extracted.kind === 'skip') continue;
    for (const chunk of chunker.chunk(extracted.text)) {
      lengths.push(tokenizer.encode(chunk.text, { add_special_tokens: true }).length);
    }
  }
  lengths.sort((a, b) => a - b);
  const over = lengths.filter((n) => n > LIMIT).length;
  const pct = (p) => lengths[Math.min(lengths.length - 1, Math.floor((p / 100) * lengths.length))];
  report.push({
    folder: path.basename(root),
    settings,
    chunks: lengths.length,
    overLimit: over,
    overLimitPercent: Number(((100 * over) / Math.max(1, lengths.length)).toFixed(1)),
    tokensMean: Number(
      (lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length)).toFixed(1),
    ),
    tokensMedian: pct(50),
    tokensP90: pct(90),
    tokensP99: pct(99),
    tokensMax: lengths[lengths.length - 1],
  });
}
console.log(JSON.stringify(report, null, 2));
