// Runs the retrieval evaluation. Needs `pnpm build`, the models installed in DOWSE_HOME
// (`dowse model download --yes`, and again with `--model bge-small`) and the corpus folder
// from eval/fetch-corpus.mjs.
//
//   node eval/run.mjs <corpus-folder> <output.json> [options]
//
//   --chunk min,max,overlap,chars   chunk settings to try (default: the ones dowse uses)
//   --label <name>                  name of this variant in the output
//   --models minilm,bge-small       which embedding models to run
//
// Every system answers every query with a ranked list of FILES (a file is ranked by its best
// chunk). Systems: BM25 as dowse's keyword search runs it (every word must match), BM25 with
// "any word" matching, MiniLM q8 and bge-small q8 through dowse's own embedding and search code,
// and the hybrid variants of eval/hybrid-variants.json (fixed in docs/decisions/0005 before any
// result existed) with the default model, through dowse's own hybrid search code.
// Queries and relevant files are fixed in eval/queries.json, which was committed before the
// first run and is not changed afterwards.
import { createHash } from 'node:crypto';
import { cpus, platform, release } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SOURCES } from './sources.mjs';
import { bootstrapMean, mean, pairedDifference } from './stats.mjs';
import { CHUNK_SETTINGS, LineChunker } from '../dist/chunk/lines.js';
import { workerCount } from '../dist/embed/pool.js';
import { defaultProvider } from '../dist/embed/provider.js';
import { embedMissing, modelOf } from '../dist/embedding.js';
import { DEFAULT_MAX_FILE_SIZE, indexRoot } from '../dist/indexer.js';
import { DEFAULT_MODEL, MODEL_KEYS } from '../dist/model/manifest.js';
import { groupByFile } from '../dist/search/group.js';
import { hybridChunks } from '../dist/search/hybrid.js';
import { buildFtsQuery } from '../dist/search/query.js';
import { SemanticSearcher } from '../dist/search/semantic.js';
import { openStore } from '../dist/store/index.js';
import { loadTokenCounter, parseChunkSettings } from './tokens.mjs';

const positional = [];
const flags = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg.startsWith('--')) flags[arg.slice(2)] = process.argv[++i];
  else positional.push(arg);
}
const [corpusArg, outputArg] = positional;
if (!corpusArg || !outputArg) {
  console.error(
    'usage: node eval/run.mjs <corpus-folder> <output.json> [--chunk ...] [--label ...]',
  );
  process.exit(2);
}
const chunkSettings = flags.chunk ? parseChunkSettings(flags.chunk) : CHUNK_SETTINGS;
const chunker = new LineChunker(chunkSettings);
const label = flags.label ?? chunker.id;
const modelKeys = flags.models ? flags.models.split(',') : MODEL_KEYS;
const home = process.env.DOWSE_HOME;
if (!home) throw new Error('set DOWSE_HOME to the folder that holds the downloaded models');
const corpus = path.resolve(corpusArg);
const queriesText = readFileSync(new URL('./queries.json', import.meta.url), 'utf8');
const queries = JSON.parse(queriesText);
const hybridVariants = JSON.parse(
  readFileSync(new URL('./hybrid-variants.json', import.meta.url), 'utf8'),
);
const HYBRID_DEPTH = 50;
const KS = [1, 5, 10];
const FILE_DEPTH = 10;

const work = mkdtempSync(path.join(tmpdir(), 'dowse-eval-'));
const dbPath = path.join(work, 'dowse.db');
let store = await openStore(dbPath);
const provider = defaultProvider(home);

/** Size of the index file in MiB. The store is closed and opened again so the WAL is folded in. */
async function indexMiB() {
  store.close();
  const bytes = [dbPath, `${dbPath}-wal`].reduce(
    (sum, file) => sum + (existsSync(file) ? statSync(file).size : 0),
    0,
  );
  store = await openStore(dbPath);
  return Number((bytes / 1048576).toFixed(1));
}

// ---- index the corpus (keyword part)
const t0 = Date.now();
const summary = await indexRoot(store, corpus, { maxFileSize: DEFAULT_MAX_FILE_SIZE, chunker });
const keywordIndexMs = Date.now() - t0;
console.error(
  `${label}: indexed ${summary.added} files, ${summary.chunks} chunks in ${keywordIndexMs} ms`,
);
const files = store.stats().files;
const keywordOnlyMiB = await indexMiB();

// How long the chunks are in tokens (MiniLM's tokenizer, no truncation), and how many are over
// the 256 the models read.
const minilmFolder = path.join(home, 'models', 'minilm', 'q8');
let tokens = null;
if (existsSync(minilmFolder)) {
  const countTokens = await loadTokenCounter(minilmFolder);
  const counts = store
    .chunksMissingVectors(Number.MAX_SAFE_INTEGER)
    .map((c) => countTokens(c.text))
    .sort((a, b) => a - b);
  const at = (p) => counts[Math.min(counts.length - 1, Math.floor((p / 100) * counts.length))];
  tokens = {
    mean: Number(mean(counts).toFixed(1)),
    median: at(50),
    p99: at(99),
    max: counts[counts.length - 1],
    over256: counts.filter((n) => n > 256).length,
    over256Percent: Number(
      ((100 * counts.filter((n) => n > 256).length) / counts.length).toFixed(2),
    ),
  };
}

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

// "Any word" uses the same query builder as the keyword leg of the hybrid search, so the hybrid
// variants are compared with exactly the keyword system they are made of.
const systems = {
  'bm25-and': (q) => toFiles(store.search(buildFtsQuery(q, 'all'), { limit: 500 })),
  'bm25-or': (q) => toFiles(store.search(buildFtsQuery(q, 'any'), { limit: 500 })),
};

const embedTimes = {};
const semanticRuns = {};
for (const key of modelKeys) {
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
  embedTimes[key].indexMiB = await indexMiB();
  console.error(`embedded ${missing} chunks with ${key} in ${seconds.toFixed(0)} s`);

  const embedder = await provider.open(key, { workers: 0 });
  const results = [];
  const hybridRuns =
    key === DEFAULT_MODEL ? Object.fromEntries(hybridVariants.map((v) => [v.label, []])) : null;
  for (const q of queries) {
    const searcher = await SemanticSearcher.open(store, embedder, q.query);
    results.push(toFiles(searcher.search(300)));
    if (hybridRuns) {
      for (const v of hybridVariants) {
        const fused = hybridChunks(store, searcher, q.query, {
          k: v.k,
          words: v.words,
          depth: HYBRID_DEPTH,
        });
        hybridRuns[v.label].push(toFiles(groupByFile(fused)));
      }
    }
  }
  await embedder.close();
  semanticRuns[key] = results;
  systems[`${key}-q8`] = (_q, index) => semanticRuns[key][index];
  for (const [name, runs] of Object.entries(hybridRuns ?? {})) {
    systems[`${name}-${key}`] = (_q, index) => runs[index];
  }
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
  // Every hybrid variant against the three systems it could be asked to beat.
  ...hybridVariants.flatMap((v) =>
    ['minilm-q8', 'bm25-and', 'bm25-or'].map((other) => [`${v.label}-${DEFAULT_MODEL}`, other]),
  ),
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

// How many lines of the file a keyword hit covers (top 10 chunks of the "any word" search).
const spans = [];
const snippetLengths = [];
for (const q of queries) {
  const terms = words(q.query).map((w) => `"${w}"`);
  for (const hit of store.search(terms.join(' OR '), { limit: 10 })) {
    spans.push(hit.endLine - hit.startLine + 1);
    snippetLengths.push(hit.snippet.length);
  }
}
spans.sort((a, b) => a - b);
const lineSpans = {
  hits: spans.length,
  mean: Number(mean(spans).toFixed(1)),
  median: spans[Math.floor(spans.length / 2)],
  p99: spans[Math.floor(spans.length * 0.99)],
  max: spans[spans.length - 1],
  meanSnippetChars: Number(mean(snippetLengths).toFixed(0)),
};

const output = {
  variant: { label, chunkerId: chunker.id, settings: chunkSettings },
  indexing: {
    files,
    chunks: store.stats().chunks,
    keywordIndexMs,
    keywordOnlyMiB,
    chunksPerFile: Number((store.stats().chunks / files).toFixed(1)),
  },
  tokens,
  lineSpans,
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
  hybrid: { variants: hybridVariants, candidateDepth: HYBRID_DEPTH, model: DEFAULT_MODEL },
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
