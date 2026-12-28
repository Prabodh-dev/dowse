// How many chunks are longer than the model's 256-token limit?
//
//   node eval/token-stats.mjs <model-folder> <folder>...
//
// <model-folder> is an installed model, for example $DOWSE_HOME/models/minilm/q8. Each folder is
// read the way dowse reads it (same crawler, extractor and chunker, from dist/), every chunk is
// tokenized without truncation, and the share above the limit is printed. Run `pnpm build` first.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { LineChunker, CHUNK_SETTINGS } from '../dist/chunk/lines.js';
import { walk } from '../dist/crawl/walk.js';
import { PlainTextExtractor, extractText } from '../dist/extract/text.js';
import { loadTokenCounter, parseChunkSettings } from './tokens.mjs';

const [modelFolder, ...folders] = process.argv.slice(2);
if (!modelFolder || folders.length === 0) {
  console.error('usage: node eval/token-stats.mjs <model-folder> <folder>...');
  process.exit(2);
}
const countTokens = await loadTokenCounter(modelFolder);
const LIMIT = 256;
// For trying other chunk sizes without editing the source: DOWSE_CHUNK="min,max,overlap,chars".
const settings = process.env.DOWSE_CHUNK
  ? parseChunkSettings(process.env.DOWSE_CHUNK)
  : CHUNK_SETTINGS;
const chunker = new LineChunker(settings);
// The corpus is plain text, so only the plain text reader is used (no PDF or Word reader starts).
const extractors = [new PlainTextExtractor()];

const report = [];
for (const folder of folders) {
  const root = path.resolve(folder);
  const lengths = [];
  for await (const event of walk({ root, maxFileSize: 1024 * 1024 })) {
    if (event.kind !== 'file') continue;
    const data = await readFile(event.absPath);
    const extracted = await extractText(extractors, { relPath: event.relPath, data });
    if (extracted.kind === 'skip') continue;
    for (const chunk of chunker.chunk(extracted.text)) {
      lengths.push(countTokens(chunk.text));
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
