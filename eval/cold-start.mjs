// What does one `dowse search --mode semantic` cost in a fresh process?
//
//   node eval/cold-start.mjs <model-home> [runs]
//
// <model-home> is a DOWSE_HOME that already holds the minilm model. For 1,000, 10,000 and 50,000
// chunks the script builds an index with SYNTHETIC unit vectors (random, seeded) and synthetic
// text, then measures:
//   wall   : the real command, `node dist/cli.js search --mode semantic ...`, start to exit
//   byMode : the same query with --mode keyword, semantic and hybrid, start to exit
//   phases : the same steps run by hand in a fresh child process, each timed
// The query is embedded by the real model. Run `pnpm build` first.
import { spawnSync } from 'node:child_process';
import { cpus, platform, release, tmpdir } from 'node:os';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const dist = (file) => pathToFileURL(path.join(root, 'dist', file)).href;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

if (process.argv[2] === 'build') {
  // node cold-start.mjs build <home> <chunks>
  const [, , , home, countText] = process.argv;
  const count = Number(countText);
  const { SqliteStore } = await import(dist('store/sqlite.js'));
  const store = new SqliteStore(path.join(home, 'dowse.db'));
  const rootRecord = store.upsertRoot('/synthetic');
  const next = rng(7);
  const perFile = 20;
  const model = { modelId: 'minilm', dtype: 'q8', dim: 384 };
  store.useIndexModel(model);
  const lexicon = Array.from({ length: 500 }, (_, i) => `word${i}`);
  for (let f = 0; f * perFile < count; f++) {
    const n = Math.min(perFile, count - f * perFile);
    store.writeFile({
      rootId: rootRecord.id,
      relPath: `f${f}.txt`,
      absPath: `/synthetic/f${f}.txt`,
      size: 1,
      mtimeMs: 1,
      hash: `h${f}`,
      chunks: Array.from({ length: n }, (_, i) => ({
        ordinal: i,
        text: Array.from({ length: 40 }, () => lexicon[Math.floor(next() * 500)]).join(' '),
        startLine: i + 1,
        endLine: i + 1,
      })),
    });
  }
  const missing = store.chunksMissingVectors(count);
  for (let i = 0; i < missing.length; i += 500) {
    store.writeVectors(
      model,
      missing.slice(i, i + 500).map((c) => {
        const v = new Float32Array(384);
        let norm = 0;
        for (let d = 0; d < 384; d++) {
          v[d] = next() * 2 - 1;
          norm += v[d] * v[d];
        }
        norm = Math.sqrt(norm);
        for (let d = 0; d < 384; d++) v[d] /= norm;
        return { chunkId: c.id, vector: v };
      }),
    );
  }
  store.close();
  process.exit(0);
}

if (process.argv[2] === 'phases') {
  // node cold-start.mjs phases <home> : one fresh process, every step timed.
  const home = process.argv[3];
  const t = {};
  let mark = performance.now();
  const lap = (name) => {
    const now = performance.now();
    t[name] = Number((now - mark).toFixed(1));
    mark = now;
  };
  t.processStart = Number(performance.now().toFixed(1)); // node boot plus loading this script
  mark = performance.now();
  const { openStore } = await import(dist('store/index.js'));
  const { defaultProvider } = await import(dist('embed/provider.js'));
  const { FlatIndex } = await import(dist('vector/flat.js'));
  lap('importModules');
  const provider = defaultProvider(home);
  const embedder = await provider.open('minilm', { workers: 0 });
  lap('modelLoad');
  const [query] = await embedder.embed(['how do I send an email from my app'], 'query');
  lap('queryEmbedding');
  const store = await openStore(path.join(home, 'dowse.db'));
  const block = store.loadVectors(store.getIndexModel());
  lap('readVectors');
  const index = new FlatIndex(block);
  const top = index.search(query, 10);
  lap('scan');
  const hits = store.chunkHits(top.map((s) => s.id));
  const lines = hits.map((h) => `${h.relPath}:${h.startLine} ${h.text.slice(0, 200)}`).join('\n');
  lap('output');
  t.total = Number(
    (
      t.processStart +
      t.importModules +
      t.modelLoad +
      t.queryEmbedding +
      t.readVectors +
      t.scan +
      t.output
    ).toFixed(1),
  );
  void lines;
  store.close();
  await embedder.close();
  console.log(JSON.stringify(t));
  process.exit(0);
}

const modelHome = process.argv[2];
const runs = Number(process.argv[3] ?? 7);
if (!modelHome) {
  console.error('usage: node eval/cold-start.mjs <model-home> [runs]');
  process.exit(2);
}
const sizes = [1000, 10000, 50000];
const results = [];
for (const size of sizes) {
  const home = mkdtempSync(path.join(tmpdir(), 'dowse-cold-'));
  cpSync(path.join(modelHome, 'models'), path.join(home, 'models'), { recursive: true });
  const built = spawnSync(process.execPath, [import.meta.filename, 'build', home, String(size)], {
    stdio: 'inherit',
  });
  if (built.status !== 0) throw new Error('build failed');
  const env = { ...process.env, DOWSE_HOME: home };
  const wall = [];
  const phaseRuns = [];
  // One unmeasured run first so the operating system has the files cached.
  spawnSync(
    process.execPath,
    [path.join(root, 'dist', 'cli.js'), 'search', '--mode', 'semantic', 'send an email'],
    { env },
  );
  for (let r = 0; r < runs; r++) {
    const start = performance.now();
    const res = spawnSync(
      process.execPath,
      [
        path.join(root, 'dist', 'cli.js'),
        'search',
        '--mode',
        'semantic',
        'how do I send an email from my app',
      ],
      { env, encoding: 'utf8' },
    );
    wall.push(performance.now() - start);
    if (res.status !== 0) throw new Error(`search failed: ${res.stderr}`);
    const phases = spawnSync(process.execPath, [import.meta.filename, 'phases', home], {
      env,
      encoding: 'utf8',
    });
    if (phases.status !== 0) throw new Error(`phases failed: ${phases.stderr}`);
    phaseRuns.push(JSON.parse(phases.stdout.trim().split('\n').at(-1)));
  }
  const keys = Object.keys(phaseRuns[0]);
  // The same query in each mode, a fresh process every time. The words come from the synthetic
  // text, so the keyword search has real work to do.
  const byMode = {};
  for (const mode of ['keyword', 'semantic', 'hybrid']) {
    const args = [path.join(root, 'dist', 'cli.js'), 'search', '--mode', mode, 'word12 word345'];
    spawnSync(process.execPath, args, { env }); // unmeasured, to warm the file cache
    const times = [];
    for (let r = 0; r < runs; r++) {
      const start = performance.now();
      const res = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
      times.push(performance.now() - start);
      if (res.status !== 0) throw new Error(`${mode} search failed: ${res.stderr}`);
    }
    byMode[mode] = { median: Math.round(median(times)), all: times.map(Math.round) };
  }
  results.push({
    chunks: size,
    runs,
    wallMsByMode: byMode,
    wallMsMedian: Math.round(median(wall)),
    wallMsAll: wall.map(Math.round),
    phaseMsMedian: Object.fromEntries(
      keys.map((k) => [k, Number(median(phaseRuns.map((p) => p[k])).toFixed(1))]),
    ),
  });
  rmSync(home, { recursive: true, force: true });
}
console.log(
  JSON.stringify(
    {
      machine: {
        platform: platform(),
        release: release(),
        node: process.version,
        cpu: cpus()[0]?.model,
        logicalCores: cpus().length,
      },
      vectors: 'synthetic random unit vectors; query embedded by the real minilm q8 model',
      results,
    },
    null,
    2,
  ),
);
