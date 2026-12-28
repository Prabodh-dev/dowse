// Picks a fixed set of real chunks for the runtime measurement: dowse's own crawler, extractor
// and chunker over a folder, then every n-th chunk so the set is spread over all files and is
// the same on every machine.
//
//   node scripts/runtime/make-chunks.mjs <folder> <output.jsonl> [count]   (run `pnpm build` first)
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [folder, output, countText = '1000'] = process.argv.slice(2);
if (!folder || !output) {
  console.error('usage: node scripts/runtime/make-chunks.mjs <folder> <output.jsonl> [count]');
  process.exit(2);
}
const dist = (file) =>
  pathToFileURL(path.resolve(import.meta.dirname, '..', '..', 'dist', file)).href;
const { LineChunker } = await import(dist('chunk/lines.js'));
const { walk } = await import(dist('crawl/walk.js'));
const { PlainTextExtractor, extractText } = await import(dist('extract/text.js'));

const root = path.resolve(folder);
const chunker = new LineChunker();
const extractors = [new PlainTextExtractor()];
const all = [];
for await (const event of walk({ root, maxFileSize: 1024 * 1024 })) {
  if (event.kind !== 'file') continue;
  const data = await readFile(event.absPath);
  const extracted = await extractText(extractors, { relPath: event.relPath, data });
  if (extracted.kind === 'skip') continue;
  for (const chunk of chunker.chunk(extracted.text)) all.push(chunk.text);
}
const count = Number(countText);
if (all.length < count) throw new Error(`only ${all.length} chunks, ${count} asked for`);
const stride = all.length / count;
const picked = Array.from({ length: count }, (_, i) => all[Math.floor(i * stride)]);
await writeFile(output, picked.map((t) => JSON.stringify(t)).join('\n') + '\n');
console.error(`${all.length} chunks in ${root}, wrote ${count} (chunker ${chunker.id})`);
