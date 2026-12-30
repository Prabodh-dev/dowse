// One search in a fresh process with every step timed.
//
//   node bench/phases.mjs <keyword|semantic|hybrid> <query>      (DOWSE_HOME says which index)
//
// Prints one JSON line. The steps are the ones `dowse search` takes, called one by one:
// processStart (node boot and loading this file), importModules, modelLoad, queryEmbedding,
// openStore, keywordQuery, readVectors, scan, fetchChunks, output.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from './lib/machine.mjs';

const dist = (file) => pathToFileURL(path.join(repoRoot, 'dist', file)).href;
const [mode, query] = process.argv.slice(2);
if (!['keyword', 'semantic', 'hybrid'].includes(mode) || !query) {
  console.error('usage: node bench/phases.mjs <keyword|semantic|hybrid> <query>');
  process.exit(2);
}
const home = process.env.DOWSE_HOME;
const wantsMeaning = mode !== 'keyword';
const wantsWords = mode !== 'semantic';

const t = { processStart: Number(performance.now().toFixed(1)) };
let mark = performance.now();
const lap = (name) => {
  const now = performance.now();
  t[name] = Number((now - mark).toFixed(1));
  mark = now;
};

const { openStore } = await import(dist('store/index.js'));
const { keywordChunks } = await import(dist('search/keyword.js'));
const { defaultProvider } = await import(dist('embed/provider.js'));
const { FlatIndex } = await import(dist('vector/flat.js'));
lap('importModules');

let embedder;
let queryVector;
if (wantsMeaning) {
  embedder = await defaultProvider(home).open('minilm', { workers: 0 });
  lap('modelLoad');
  [queryVector] = await embedder.embed([query], 'query');
  lap('queryEmbedding');
}
const store = await openStore(path.join(home, 'dowse.db'));
try {
  lap('openStore');
  let lines = [];
  if (wantsWords) {
    const hits = keywordChunks(store, query, { words: 'all', depth: 50 });
    lap('keywordQuery');
    lines.push(...hits.map((h) => `${h.relPath} ${h.snippet}`));
  }
  if (wantsMeaning) {
    const model = store.getIndexModel();
    let block;
    if (process.env.DOWSE_VECTOR_CACHE === 'off') {
      block = store.loadVectors(model);
    } else {
      const { loadVectorsCached } = await import(dist('vector/cache.js'));
      block = loadVectorsCached(store, model, path.join(home, 'vectors.cache'));
    }
    lap('readVectors');
    const top = new FlatIndex(block).search(queryVector, 50);
    lap('scan');
    lines.push(
      ...store.chunkHits(top.map((s) => s.id)).map((h) => `${h.relPath} ${h.text.slice(0, 200)}`),
    );
    lap('fetchChunks');
  }
  const out = lines.join('\n');
  lap('output');
  t.total = Number(
    Object.values(t)
      .reduce((a, b) => a + b, 0)
      .toFixed(1),
  );
  t.outputBytes = out.length;
} finally {
  store.close();
  await embedder?.close();
}
console.log(JSON.stringify(t));
