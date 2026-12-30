// The same queries in one process that keeps everything open: the case of a long-running
// program (the watcher or a script), where the model, the store and the vectors are loaded once.
//
//   node bench/warm.mjs <keyword|semantic|hybrid> <queries.json> <runs>   (DOWSE_HOME says which index)
//
// Prints one JSON line: the one-time cost of opening, and the time of each query in ms.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from './lib/machine.mjs';

const dist = (file) => pathToFileURL(path.join(repoRoot, 'dist', file)).href;
const [mode, queriesFile, runsText] = process.argv.slice(2);
const runs = Number(runsText);
if (!['keyword', 'semantic', 'hybrid'].includes(mode) || !queriesFile || !(runs > 0)) {
  console.error('usage: node bench/warm.mjs <keyword|semantic|hybrid> <queries.json> <runs>');
  process.exit(2);
}
const lists = JSON.parse(readFileSync(queriesFile, 'utf8'));
const queries = mode === 'keyword' ? lists.keyword : lists.questions;
const home = process.env.DOWSE_HOME;

const { openStore } = await import(dist('store/index.js'));
const { keywordChunks } = await import(dist('search/keyword.js'));
const { defaultProvider } = await import(dist('embed/provider.js'));
const { FlatIndex } = await import(dist('vector/flat.js'));

const wantsMeaning = mode !== 'keyword';
const wantsWords = mode !== 'semantic';
const store = await openStore(path.join(home, 'dowse.db'));
let embedder;
try {
  const opening = performance.now();
  let index;
  if (wantsMeaning) {
    embedder = await defaultProvider(home).open('minilm', { workers: 0 });
    index = new FlatIndex(store.loadVectors(store.getIndexModel()));
  }
  const openMs = performance.now() - opening;
  const times = [];
  for (let i = 0; i < runs; i++) {
    const query = queries[i % queries.length];
    const start = performance.now();
    if (wantsWords) keywordChunks(store, query, { words: 'all', depth: 50 });
    if (wantsMeaning) {
      const [vector] = await embedder.embed([query], 'query');
      store.chunkHits(index.search(vector, 50).map((s) => s.id));
    }
    times.push(performance.now() - start);
  }
  console.log(JSON.stringify({ mode, openMs, times }));
} finally {
  store.close();
  await embedder?.close();
}
