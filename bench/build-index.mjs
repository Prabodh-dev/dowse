// Builds a dowse index of N chunks without the embedding model, through the store interface.
//
//   node bench/build-index.mjs <base-folder> <home> <tree> <chunks> [seed]
//
// The text is recombined from sentences of the real corpus, the vectors are derived from the
// real MiniLM vectors (see bench/lib/vectors.mjs), and every file is also written to <tree> so
// the watcher can run on the index. Needs `pnpm build`.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from './lib/machine.mjs';
import { buildTexts, sentencePool } from './lib/text.mjs';
import { derivedVectors } from './lib/vectors.mjs';

const dist = (file) => pathToFileURL(path.join(repoRoot, 'dist', file)).href;

export const CHUNKS_PER_FILE = 20;
export const MODEL = { modelId: 'minilm', dtype: 'q8', dim: 384 };

/** Reads what ensureBase wrote: the texts of the real chunks and their real vectors. */
export function readBase(baseDir) {
  const texts = JSON.parse(readFileSync(path.join(baseDir, 'base-texts.json'), 'utf8'));
  const bytes = readFileSync(path.join(baseDir, 'base-vectors.f32'));
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  return { texts, data, dim: MODEL.dim };
}

/**
 * Creates <home>/dowse.db with `count` chunks in files of 20 under <tree>, replacing what was
 * there. Returns what was built and how long it took. The store is closed on every path.
 */
export async function buildIndex({ baseDir, home, tree, count, seed = 1 }) {
  const started = performance.now();
  const base = readBase(baseDir);
  const pool = sentencePool(base.texts);
  const texts = buildTexts({ pool, count, seed, realChunks: base.texts });
  const vectors = derivedVectors({ baseData: base.data, dim: base.dim, count, seed: seed + 1000 });

  mkdirSync(home, { recursive: true });
  rmSync(path.join(home, 'vectors.cache'), { force: true });
  for (const suffix of ['', '-wal', '-shm'])
    rmSync(path.join(home, `dowse.db${suffix}`), { force: true });
  rmSync(tree, { recursive: true, force: true });
  mkdirSync(tree, { recursive: true });

  const { SqliteStore } = await import(dist('store/sqlite.js'));
  const { LineChunker } = await import(dist('chunk/lines.js'));
  const store = new SqliteStore(path.join(home, 'dowse.db'));
  try {
    const root = store.upsertRoot(tree);
    store.useIndexModel(MODEL);
    const files = Math.ceil(count / CHUNKS_PER_FILE);
    for (let f = 0; f < files; f++) {
      const slice = texts.slice(f * CHUNKS_PER_FILE, (f + 1) * CHUNKS_PER_FILE);
      const abs = path.join(tree, `f${f}.txt`);
      writeFileSync(abs, `${slice.join('\n\n')}\n`);
      const stat = statSync(abs);
      store.writeFile({
        rootId: root.id,
        relPath: `f${f}.txt`,
        absPath: abs,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hash: `derived-${f}`,
        chunks: slice.map((text, i) => ({
          ordinal: i,
          text,
          startLine: i * 2 + 1,
          endLine: i * 2 + 1,
        })),
      });
    }
    // The same chunker id the indexer writes, so `dowse index` does not read every file again.
    store.setMeta('chunker', new LineChunker().id);
    store.markRootIndexed(root.id, Date.now());
    const missing = store.chunksMissingVectors(count + 1);
    const rows = [];
    let i = 0;
    for (const chunk of missing) {
      rows.push({ chunkId: chunk.id, vector: vectors.next().value });
      if (++i % 1000 === 0) {
        store.writeVectors(MODEL, rows.splice(0));
      }
    }
    if (rows.length > 0) store.writeVectors(MODEL, rows);
    const stats = store.stats();
    if (stats.chunks !== count || stats.embedded !== count) {
      throw new Error(
        `built ${stats.chunks} chunks and ${stats.embedded} vectors, wanted ${count}`,
      );
    }
    // Through the function the product uses, so that a search can use the file.
    const { buildVectorCache } = await import(dist('vector/cache.js'));
    const cacheFile = path.join(home, 'vectors.cache');
    const result = await buildVectorCache(store, MODEL, cacheFile);
    if (result !== 'written') throw new Error(`the vector cache was not written (${result})`);
    return {
      chunks: count,
      files,
      seed,
      buildMs: performance.now() - started,
      cacheBytes: statSync(cacheFile).size,
    };
  } finally {
    store.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [baseDir, home, tree, countText, seedText] = process.argv.slice(2);
  if (!tree || !countText) {
    console.error('usage: node bench/build-index.mjs <base-folder> <home> <tree> <chunks> [seed]');
    process.exit(2);
  }
  const built = await buildIndex({
    baseDir: path.resolve(baseDir),
    home: path.resolve(home),
    tree: path.resolve(tree),
    count: Number(countText),
    seed: seedText ? Number(seedText) : 1,
  });
  console.log(JSON.stringify(built));
}
