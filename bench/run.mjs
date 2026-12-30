// The benchmark harness: builds indexes of growing size, measures them, and writes one JSON file.
//
//   node bench/run.mjs --profile sandbox|ci --label linux-sandbox [--out file] [--work dir]
//                      [--corpus dir] [--model-from <DOWSE_HOME holding models/>] [--only a,b]
//
// Blocks: base (real corpus, index speed), search (per size), update (incremental, watcher),
// install. Needs `pnpm build`. See BENCHMARKS.md for what each number means.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildIndex } from './build-index.mjs';
import { ensureCorpus, ensureModel, exportBase, indexSpeed, workerCounts } from './blocks/base.mjs';
import { installAndFirstRun, pack, removeInstall } from './blocks/install.mjs';
import { diskUse, searchMemory, timePhases, timeSearches, timeWarm } from './blocks/search.mjs';
import { cacheBlock } from './blocks/cache.mjs';
import { incrementalIndex, watcherLatency, watcherMemory } from './blocks/update.mjs';
import { commitOf, describeMachine, repoRoot } from './lib/machine.mjs';
import { round } from './lib/stats.mjs';

export const PROFILES = {
  sandbox: {
    sizes: [1000, 10000, 50000, 100000, 250000, 500000],
    maxSize: { keyword: 500000, semantic: 500000, hybrid: 500000 },
    repeats: 1,
    runs: 30,
    installRepeats: 1,
    indexSpeedRepeats: 1,
    cache: { size: 100000, warmups: 3, pairs: 60 },
  },
  ci: {
    sizes: [1000, 10000, 50000, 100000, 250000],
    maxSize: { keyword: 250000, semantic: 100000, hybrid: 100000 },
    repeats: 2,
    runs: 30,
    installRepeats: 2,
    indexSpeedRepeats: 1,
    cache: { size: 100000, warmups: 3, pairs: 60 },
  },
};

const ALL_BLOCKS = ['base', 'search', 'update', 'install', 'cache'];
const MODES = ['keyword', 'semantic', 'hybrid'];

function args() {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return out;
}

export async function main(options) {
  const profile = PROFILES[options.profile];
  if (!profile) throw new Error(`unknown profile '${options.profile}' (sandbox or ci)`);
  const blocks = (options.only ?? ALL_BLOCKS.join(',')).split(',');
  const work = options.work
    ? path.resolve(options.work)
    : mkdtempSync(path.join(tmpdir(), 'dowse-bench-'));
  mkdirSync(work, { recursive: true });
  const corpus = options.corpus ? path.resolve(options.corpus) : path.join(work, 'corpus');
  const modelHome = path.join(work, 'model-home');
  const baseDir = path.join(work, 'base');
  const out = path.resolve(
    options.out ?? path.join(repoRoot, 'bench', 'results', `${options.label}.json`),
  );
  const sizes = options.sizes ? options.sizes.split(',').map(Number) : profile.sizes;
  const queriesFile = path.join(repoRoot, 'bench', 'queries.json');
  const queries = JSON.parse(readFileSync(queriesFile, 'utf8'));

  const result = {
    schema: 1,
    label: options.label,
    profile: options.profile,
    commit: commitOf(),
    machine: describeMachine(),
    data: {
      text: 'sentences recombined from the real chunks of the Django 6.1.4 and Flask 3.1.3 documentation',
      vectors:
        'DERIVED: real MiniLM (q8) vectors of the real chunks, sampled with a seeded perturbation and renormalised',
      query: 'the query is embedded by the real model at search time',
    },
    settings: { ...profile, sizes },
    base: null,
    indexSpeed: [],
    search: [],
    update: null,
    install: [],
  };
  const save = () => writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  const log = (text) => console.error(`[bench ${new Date().toISOString().slice(11, 19)}] ${text}`);

  ensureModel({ home: modelHome, modelFrom: options['model-from'] });
  if (blocks.includes('base') || !existsSync(path.join(baseDir, 'base-texts.json'))) {
    log('fetching the corpus and indexing it with the real model');
    ensureCorpus(corpus);
    const workers = workerCounts();
    const runs = [];
    let last = null;
    for (let r = 0; r < profile.indexSpeedRepeats; r++) {
      const measured = indexSpeed({ work, modelHome, corpus, workers });
      runs.push(measured.results);
      last = measured.lastHome;
    }
    result.indexSpeed = runs.length === 1 ? runs[0] : runs;
    result.base = await exportBase({ home: last, baseDir });
    rmSync(last, { recursive: true, force: true });
    save();
  }

  if (blocks.includes('search') || blocks.includes('update')) {
    const home = path.join(work, 'home');
    const tree = path.join(work, 'tree');
    ensureModel({ home, modelFrom: modelHome });
    for (const size of sizes) {
      log(`building ${size} chunks`);
      const built = await buildIndex({ baseDir, home, tree, count: size, seed: 1 });
      const entry = { chunks: size, files: built.files, buildMs: round(built.buildMs), modes: {} };
      if (blocks.includes('search')) {
        entry.disk = diskUse({ home, chunks: size });
        for (const mode of MODES) {
          if (size > profile.maxSize[mode]) continue;
          log(`${size} chunks, ${mode}`);
          entry.modes[mode] = {
            fresh: timeSearches({
              home,
              mode,
              queries,
              runs: profile.runs,
              repeats: profile.repeats,
            }),
            phases: timePhases({ home, mode, queries }),
            warm: timeWarm({ home, mode, queriesFile, runs: 63 }),
            memory: searchMemory({ home, mode, queries }),
          };
          save();
        }
        entry.watcherIdlePeakRssMiB = await watcherMemory({ home, tree, work });
      }
      if (blocks.includes('update') && size === 50000) {
        log('incremental re-index at 50000 chunks');
        result.update = {
          ...result.update,
          incremental: {
            chunks: size,
            ...incrementalIndex({ home, tree }),
            // The same, with the cache file written at the end of the run.
            withCache: incrementalIndex({ home, tree, firstFile: 3, cache: 'on' }),
          },
        };
      }
      if (blocks.includes('update') && size === 10000) {
        log('watcher latency at 10000 chunks');
        result.update = {
          ...result.update,
          watcher: { chunks: size, ...(await watcherLatency({ home, tree, work })) },
        };
      }
      result.search.push(entry);
      save();
    }
  }

  if (blocks.includes('install')) {
    log('install and first run');
    const packed = pack(path.join(work, 'pack'));
    result.installTarballBytes = packed.tarballBytes;
    for (let r = 0; r < profile.installRepeats; r++) {
      const withGpu = installAndFirstRun({ work, tarball: packed.tarball, skipGpuDownload: false });
      const skipped = installAndFirstRun({
        work,
        tarball: packed.tarball,
        skipGpuDownload: true,
        modelFrom: withGpu.home,
      });
      for (const run of [withGpu, skipped]) {
        const { prefix, home, ...kept } = run;
        void home;
        result.install.push({ repeat: r + 1, ...kept });
        removeInstall(prefix);
      }
      save();
    }
  }
  if (blocks.includes('cache')) {
    const { size, warmups, pairs } = profile.cache;
    const home = path.join(work, 'home');
    const tree = path.join(work, 'tree');
    ensureModel({ home, modelFrom: modelHome });
    log(`building ${size} chunks for the cache comparison`);
    await buildIndex({ baseDir, home, tree, count: size, seed: 1 });
    log(`cache on and off, ${pairs} pairs`);
    result.cacheAB = cacheBlock({ home, chunks: size, queries, warmups, pairs });
    save();
  }
  save();
  log(`wrote ${out}`);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const options = args();
  if (!options.profile || !options.label) {
    console.error(
      'usage: node bench/run.mjs --profile sandbox|ci --label <name> [--out file] [--work dir] [--corpus dir] [--model-from dir] [--only base,search,update,install] [--sizes 1000,10000]',
    );
    process.exit(2);
  }
  await main(options);
}
