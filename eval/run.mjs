// Runs the retrieval evaluation. Needs `pnpm build`, the models installed in DOWSE_HOME
// (`dowse model download --yes`, and again with `--model bge-small`) and the corpus folder
// from eval/fetch-corpus.mjs.
//
//   node eval/run.mjs <corpus-folder> <output.json>
//
// Every system answers every query with a ranked list of FILES (a file is ranked by its best
// chunk). Systems: BM25 as dowse's keyword search runs it (every word must match), BM25 with
// "any word" matching, MiniLM q8 and bge-small q8 through dowse's own embedding and search code.
// Queries and relevant files are fixed in eval/queries.json, which was committed before the
// first run and is not changed afterwards.
import { createHash } from 'node:crypto';
import { cpus, platform, release } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SOURCES } from './sources.mjs';
import { bootstrapMean, mean, pairedDifference } from './stats.mjs';
import { workerCount } from '../dist/embed/pool.js';
import { defaultProvider } from '../dist/embed/provider.js';
import { embedMissing, modelOf } from '../dist/embedding.js';
import { DEFAULT_MAX_FILE_SIZE, indexRoot } from '../dist/indexer.js';
import { MODEL_KEYS } from '../dist/model/manifest.js';
import { buildFtsQuery } from '../dist/search/query.js';
import { semanticSearch } from '../dist/search/semantic.js';
import { openStore } from '../dist/store/index.js';

const [corpusArg, outputArg] = process.argv.slice(2);
if (!corpusArg || !outputArg) {
  console.error('usage: node eval/run.mjs <corpus-folder> <output.json>');
  process.exit(2);
}
const home = process.env.DOWSE_HOME;
if (!home) throw new Error('set DOWSE_HOME to the folder that holds the downloaded models');
const corpus = path.resolve(corpusArg);
const queriesText = readFileSync(new URL('./queries.json', import.meta.url), 'utf8');
const queries = JSON.parse(queriesText);
const KS = [1, 5, 10];
const FILE_DEPTH = 10;

const work = mkdtempSync(path.join(tmpdir(), 'dowse-eval-'));
const store = await openStore(path.join(work, 'dowse.db'));
const provider = defaultProvider(home);

// ---- index the corpus (keyword part)
const t0 = Date.now();
const summary = await indexRoot(store, corpus, { maxFileSize: DEFAULT_MAX_FILE_SIZE });
console.error(`indexed ${summary.added} files, ${summary.chunks} chunks in ${Date.now() - t0} ms`);
const files = store.stats().files;

/** Unique files in order of first appearance. */
function toFiles(hits, depth = FILE_DEPTH) {
  const seen = [];
  for (const hit of hits) {
    const rel = path.relative(corpus, hit.absPath).split(path.sep).join('/');
    if (!seen.includes(rel)) seen.push(rel);
    if (seen.length === depth) break;
  }
  return seen;
}

const words = (text) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];

const systems = {
  'bm25-and': (q) => toFiles(store.search(buildFtsQuery(q), { limit: 500 })),
  'bm25-or': (q) => {
    const terms = words(q).map((w) => `"${w}"`);
    return toFiles(store.search(terms.join(' OR '), { limit: 500 }));
  },
};

const embedTimes = {};
const semanticRuns = {};
for (const key of MODEL_KEYS) {
  if (!provider.isInstalled(key)) {
    console.error(`model ${key} is not installed, skipping`);
    continue;
  }
  const pool = await provider.open(key, { workers: workerCount(process.env) });
  store.useIndexModel(modelOf(pool));
  const started = Date.now();
  const missing = store.stats().missing;
  await embedMissing(store, pool, {});
  const seconds = (Date.now() - started) / 1000;
  embedTimes[key] = {
    chunks: missing,
    seconds: Number(seconds.toFixed(1)),
    chunksPerSecond: Number((missing / seconds).toFixed(1)),
  };
  await pool.close();
  console.error(`embedded ${missing} chunks with ${key} in ${seconds.toFixed(0)} s`);

  const embedder = await provider.open(key, { workers: 0 });
  const results = [];
  for (const q of queries) {
    const hits = await semanticSearch(store, embedder, q.query, { limit: 300 });
    results.push(toFiles(hits));
  }
  await embedder.close();
  semanticRuns[key] = results;
  systems[`${key}-q8`] = (_q, index) => semanticRuns[key][index];
}

// ---- score
function scoreOne(ranked, relevant) {
  const rel = new Set(relevant);
  const out = {};
  for (const k of KS) {
    out[`recall@${k}`] = ranked.slice(0, k).filter((f) => rel.has(f)).length / rel.size;
  }
  const first = ranked.slice(0, 10).findIndex((f) => rel.has(f));
  out['mrr@10'] = first === -1 ? 0 : 1 / (first + 1);
  return out;
}

const METRICS = [...KS.map((k) => `recall@${k}`), 'mrr@10'];
const perSystem = {};
for (const [name, run] of Object.entries(systems)) {
  perSystem[name] = queries.map((q, i) => {
    const ranked = run(q.query, i);
    return { id: q.id, ranked, ...scoreOne(ranked, q.relevant) };
  });
}

const kinds = ['all', 'lexical', 'paraphrase'];
const select = (kind) =>
  queries
    .map((q, i) => [q, i])
    .filter(([q]) => kind === 'all' || q.kind === kind)
    .map(([, i]) => i);
const aggregate = {};
for (const [name, rows] of Object.entries(perSystem)) {
  aggregate[name] = {};
  for (const kind of kinds) {
    const idx = select(kind);
    aggregate[name][kind] = { queries: idx.length };
    for (const metric of METRICS) {
      const values = idx.map((i) => rows[i][metric]);
      const [lo, hi] = bootstrapMean(values);
      aggregate[name][kind][metric] = {
        mean: Number(mean(values).toFixed(4)),
        ci95: [Number(lo.toFixed(4)), Number(hi.toFixed(4))],
      };
    }
  }
}

// Paired differences between the systems that matter for the decision.
const pairs = [
  ['bge-small-q8', 'minilm-q8'],
  ['minilm-q8', 'bm25-or'],
  ['bge-small-q8', 'bm25-or'],
  ['minilm-q8', 'bm25-and'],
].filter(([a, b]) => perSystem[a] && perSystem[b]);
const differences = {};
for (const [a, b] of pairs) {
  differences[`${a} minus ${b}`] = {};
  for (const kind of kinds) {
    const idx = select(kind);
    differences[`${a} minus ${b}`][kind] = {};
    for (const metric of METRICS) {
      const d = pairedDifference(
        idx.map((i) => perSystem[a][i][metric]),
        idx.map((i) => perSystem[b][i][metric]),
      );
      differences[`${a} minus ${b}`][kind][metric] = {
        diff: Number(d.diff.toFixed(4)),
        ci95: d.interval.map((x) => Number(x.toFixed(4))),
        distinguishable: d.interval[0] > 0 || d.interval[1] < 0,
      };
    }
  }
}

// Diagnostic, computed after the fact and not used to change any query: how many of the query's
// words (four letters or more) appear in the text of its relevant files.
const overlap = {};
for (const kind of ['lexical', 'paraphrase']) {
  const shares = [];
  for (const q of queries.filter((x) => x.kind === kind)) {
    const text = q.relevant
      .map((r) => readFileSync(path.join(corpus, r), 'utf8').toLowerCase())
      .join(' ');
    const ws = words(q.query).filter((w) => w.length >= 4);
    shares.push(ws.length === 0 ? 0 : ws.filter((w) => text.includes(w)).length / ws.length);
  }
  overlap[kind] = Number(mean(shares).toFixed(3));
}

const output = {
  generatedAt: new Date().toISOString(),
  env: {
    platform: platform(),
    release: release(),
    node: process.version,
    cpu: cpus()[0]?.model,
    logicalCores: cpus().length,
  },
  corpus: {
    sources: SOURCES.map(({ name, title, version, sha256, license }) => ({
      name,
      title,
      version,
      sha256,
      license,
    })),
    files,
    chunks: store.stats().chunks,
  },
  queries: {
    count: queries.length,
    sha256: createHash('sha256').update(queriesText).digest('hex'),
  },
  metrics: METRICS,
  embedTimes,
  aggregate,
  differences,
  queryWordOverlapWithRelevantFiles: overlap,
  perQuery: Object.fromEntries(Object.entries(perSystem)),
};
writeFileSync(outputArg, `${JSON.stringify(output, null, 2)}\n`);
store.close();
rmSync(work, { recursive: true, force: true });
console.error(`wrote ${outputArg}`);
