// Writes BENCHMARKS.md from the JSON files in bench/results/, so no number is typed by hand.
//
//   node bench/report.mjs [results-folder] [output-file]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from './lib/machine.mjs';

export const BUDGET_MS = 1000;
/** The size each mode is held to (chunks): see docs/decisions/0007-performance-at-scale.md. */
export const BUDGET_SIZE = { keyword: 250000, semantic: 100000, hybrid: 100000 };
const MODES = ['keyword', 'semantic', 'hybrid'];

const n = (x) =>
  x === null || x === undefined || Number.isNaN(x) ? '-' : Number(x).toLocaleString('en-US');
const ms = (x) =>
  x === null || x === undefined ? '-' : x >= 100 ? String(Math.round(x)) : x.toFixed(1);
const mib = (x) =>
  x === null || x === undefined ? '-' : x >= 100 ? String(Math.round(x)) : x.toFixed(1);
const table = (head, rows) =>
  [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

/** The medians of one cell, one per repeat, as "a / b" with a star when a repeat was unstable. */
export function cellText(blocks, field = 'median') {
  return blocks
    .map((b) => `${ms(b[field])}${b.unstable && field === 'median' ? '*' : ''}`)
    .join(' / ');
}

/** The worst (highest) median of a cell's repeats: what the budget is judged on. */
export const worstMedian = (blocks) => Math.max(...blocks.map((b) => b.median));

/**
 * For each mode: the first measured size whose worst median is above the budget, or null when
 * none is, together with the largest size measured and the median at the size the rule names.
 */
export function crossings(result) {
  const out = {};
  for (const mode of MODES) {
    const cells = result.search
      .filter((e) => e.modes[mode])
      .map((e) => ({ chunks: e.chunks, worst: worstMedian(e.modes[mode].fresh) }));
    const crossed = cells.find((c) => c.worst > BUDGET_MS);
    const atBudget = cells.find((c) => c.chunks === BUDGET_SIZE[mode]);
    out[mode] = {
      firstAbove: crossed ? crossed.chunks : null,
      largestMeasured: cells.length ? cells[cells.length - 1].chunks : null,
      atBudgetSize: atBudget ? atBudget.worst : null,
      met: atBudget ? atBudget.worst <= BUDGET_MS : null,
    };
  }
  return out;
}

/** The step with the largest time among the real steps of one search. */
export function largestPhase(phases) {
  const skip = new Set(['total', 'processStart']);
  let best = null;
  for (const [name, value] of Object.entries(phases)) {
    if (skip.has(name)) continue;
    if (best === null || value > best[1]) best = [name, value];
  }
  return best ? best[0] : null;
}

function machineSection(results) {
  return table(
    ['File', 'System', 'CPU', 'Cores', 'RAM (MiB)', 'Node.js', 'Commit'],
    results.map((r) => [
      `\`${r.label}.json\``,
      `${r.machine.platform} ${r.machine.arch} ${r.machine.osRelease}`,
      r.machine.cpu,
      n(r.machine.logicalCores),
      n(r.machine.ramMiB),
      r.machine.node,
      r.commit ? `\`${r.commit.slice(0, 7)}\`` : '-',
    ]),
  );
}

function searchSection(r) {
  const parts = [];
  for (const mode of MODES) {
    const rows = r.search
      .filter((e) => e.modes[mode])
      .map((e) => {
        const b = e.modes[mode].fresh;
        return [
          n(e.chunks),
          cellText(b),
          cellText(b, 'p95'),
          cellText(b, 'min'),
          cellText(b, 'max'),
          String(b[0].n),
          e.modes[mode].warm ? ms(e.modes[mode].warm.median) : '-',
        ];
      });
    if (rows.length === 0) continue;
    parts.push(
      `**${mode}**\n\n${table(['Chunks', 'Median (ms)', 'p95 (ms)', 'Min (ms)', 'Max (ms)', 'Runs', 'Warm median (ms)'], rows)}`,
    );
  }
  return parts.join('\n\n');
}

function budgetSection(results) {
  const rows = [];
  for (const r of results) {
    const c = crossings(r);
    for (const mode of MODES) {
      const x = c[mode];
      rows.push([
        `\`${r.label}\``,
        mode,
        n(BUDGET_SIZE[mode]),
        x.atBudgetSize === null ? 'not measured' : `${ms(x.atBudgetSize)} ms`,
        x.met === null ? '-' : x.met ? 'met' : 'missed',
        x.firstAbove === null
          ? `not reached (largest measured: ${n(x.largestMeasured)})`
          : n(x.firstAbove),
      ]);
    }
  }
  return table(
    [
      'File',
      'Mode',
      'Budget size',
      'Worst median at that size',
      'Budget',
      'First size above 1.0 s',
    ],
    rows,
  );
}

function phaseSection(r) {
  const rows = [];
  for (const e of r.search) {
    for (const mode of MODES) {
      const p = e.modes[mode]?.phases;
      if (!p) continue;
      rows.push([
        n(e.chunks),
        mode,
        ms(p.processStart),
        ms(p.importModules),
        ms(p.modelLoad),
        ms(p.queryEmbedding),
        ms(p.openStore),
        ms(p.keywordQuery),
        ms(p.readVectors),
        ms(p.scan),
        ms(p.fetchChunks),
        `**${largestPhase(p)}**`,
      ]);
    }
  }
  return table(
    [
      'Chunks',
      'Mode',
      'Process start',
      'Imports',
      'Model load',
      'Query embedding',
      'Open store',
      'Keyword query',
      'Read vectors',
      'Scan',
      'Fetch chunks',
      'Largest',
    ],
    rows,
  );
}

function memoryDiskSection(r) {
  const rows = r.search.map((e) => [
    n(e.chunks),
    e.disk ? mib(e.disk.dbBytes / 1048576) : '-',
    e.disk ? ms(e.disk.bytesPerChunk) : '-',
    e.disk ? ms(e.disk.withoutVectorsBytesPerChunk) : '-',
    e.disk ? ms(e.disk.vectorPayloadBytesPerChunk) : '-',
    ...MODES.map((m) => (e.modes[m] ? mib(e.modes[m].memory.peakRssMiB) : '-')),
    mib(e.watcherIdlePeakRssMiB),
  ]);
  return table(
    [
      'Chunks',
      'Database (MiB)',
      'Bytes per chunk',
      'Without vectors',
      'Vector bytes per chunk',
      'Keyword search peak (MiB)',
      'Semantic search peak (MiB)',
      'Hybrid search peak (MiB)',
      'Idle watcher peak (MiB)',
    ],
    rows,
  );
}

function indexSection(r) {
  const runs = Array.isArray(r.indexSpeed[0]) ? r.indexSpeed : [r.indexSpeed];
  const rows = runs.flatMap((list) =>
    list.map((x) => [
      n(x.workers),
      n(x.files),
      n(x.chunks),
      ms(x.totalMs / 1000),
      ms(x.chunksPerSecondTotal),
      x.embedMs === null ? '-' : ms(x.chunksPerSecondEmbedding),
    ]),
  );
  const parts = [
    table(
      ['Workers', 'Files', 'Chunks', 'Total (s)', 'Chunks/s overall', 'Chunks/s embedding only'],
      rows,
    ),
  ];
  const u = r.update;
  if (u?.incremental) {
    const i = u.incremental;
    parts.push(
      `Re-indexing after one file changed, in an index of ${n(i.chunks)} chunks: ${ms(i.changedMedianMs)} ms at the median of ${i.trials.length} runs (${i.trials.map((t) => `${t.chunksEmbedded}`).join(', ')} chunks embedded). With nothing changed: ${ms(i.nothingChangedMs)} ms. These runs do not write the vector cache file (\`DOWSE_VECTOR_CACHE=off\`).`,
    );
    if (i.withCache) {
      parts.push(
        `The same with the vector cache file written at the end of the run: ${ms(i.withCache.changedMedianMs)} ms at the median of ${i.withCache.trials.length} runs; with nothing changed: ${ms(i.withCache.nothingChangedMs)} ms.`,
      );
    }
  }
  if (u?.watcher) {
    const w = u.watcher;
    parts.push(
      `Watcher, in an index of ${n(w.chunks)} chunks: from saving a text file until \`dowse search --mode keyword\` finds it, median ${ms(w.textFileMedianMs)} ms (${w.textFileMs.map(ms).join(', ')}); a PDF, median ${ms(w.pdfMedianMs)} ms (${w.pdfMs.map(ms).join(', ')}). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: ${mib(w.watcherPeakRssMiB)} MiB.`,
    );
  }
  return parts.join('\n\n');
}

function installSection(r) {
  if (!r.install || r.install.length === 0) return '_not measured in this file_';
  const rows = r.install.map((x) => [
    String(x.repeat),
    x.skipGpuDownload ? 'skip' : 'not set',
    ms(x.installMs / 1000),
    mib(x.installedMiB),
    x.modelDownloadMs === undefined
      ? '(copied)'
      : `${ms(x.modelDownloadMs / 1000)} s, ${mib(x.modelDownloadMiB)} MiB`,
    ms(x.firstIndexMs),
    ms(x.firstSearchMs),
  ]);
  return `${table(['Repeat', 'ONNXRUNTIME_NODE_INSTALL', 'npm install (s)', 'node_modules (MiB)', 'Model download', 'First index (ms)', 'First search (ms)'], rows)}\n\nTarball: ${n(r.installTarballBytes)} bytes.`;
}

const INTRO = `# Benchmarks

How fast dowse is, measured on indexes from 1,000 to 500,000 chunks. Every number in this file is written by \`node bench/report.mjs\` from the JSON files in [bench/results](bench/results); nothing is typed by hand. The question, the plan and the rule that decides what to build are in [docs/decisions/0007-performance-at-scale.md](docs/decisions/0007-performance-at-scale.md).

## What was measured and how

- **Fresh-process search** is the real built command (\`node dist/cli.js search --mode <mode> <query>\`) timed from spawn to exit, in a new process every time, after 3 discarded runs, with the operating system's file cache warm. At least 30 timed runs per size and mode, rotating through 24 queries (\`bench/queries.json\`: words for keyword mode, questions of the evaluation for semantic and hybrid). Median, p95, minimum and maximum; a result is marked with * when the interquartile range is above 20 percent of the median. The semantic and hybrid searches load the real model and embed the query.
- **Warm** is the same queries in one process that keeps the model, the store and the vectors loaded (\`bench/warm.mjs\`).
- **Phases** are the steps of one search timed one by one in a fresh process (\`bench/phases.mjs\`), median of 5.
- **Memory** is the peak resident set size of the process, from \`process.resourceUsage().maxRSS\` written at exit (\`bench/rss-hook.mjs\`), the same on Linux, Windows and macOS.
- **Index speed** is the real corpus (the Django 6.1.4 and Flask 3.1.3 documentation of the evaluation) indexed with the real model.
- **Watcher** latency is the time from writing a file until \`dowse search --mode keyword\` finds it, polling with a full search every 50 ms.
- **Install** is the packed tarball installed with plain \`npm install\`, with and without \`ONNXRUNTIME_NODE_INSTALL=skip\`, then a first run on three small files.

The steps of the phase table do not add up to the wall time of the search table: the phases are timed inside one process that calls the same functions one by one, so they leave out the command line's own start-up and the process exit. The commit in the machine table is the commit the run started from; the benchmark code was added on top of it, and the code of \`dowse\` itself is the same.

## Real data and derived data

The indexes of 1,000 chunks and up are **derived**. Their text is made of sentences sampled from the real chunks of the corpus, recombined into chunks of 45 to 72 words (no chunk equals a real one or another); the word frequencies are the real ones. Their vectors are the **real MiniLM vectors of the real chunks, sampled with a small seeded perturbation and renormalised to unit length**. The time of an exact scan does not depend on the values in the vectors, so the search times are valid for an index of that size; what would depend on them is the recall of an approximate index, which this file does not measure. Everything is seeded and deterministic. The index speed, the corpus size and the query embedding use real data.

## Not measured

A cold file cache (a search right after a restart), spinning disks, other embedding models, Windows and macOS above the sizes in their files, concurrent searches, searches restricted with \`--path\`, and PDF and Word files at scale (the indexes hold text files). \`ripgrep\` as a baseline was left out: its npm packages download a binary in an install script, which rule (b) of [0006](docs/decisions/0006-documents-and-cli.md) does not allow.

## Reproducing

\`\`\`bash
pnpm install --frozen-lockfile
pnpm build
node bench/run.mjs --profile sandbox --label my-machine     # up to 500,000 chunks; about an hour
node bench/run.mjs --profile ci --label my-machine --sizes 1000,10000   # a short run
node bench/report.mjs                                       # rewrites this file
\`\`\`

The run downloads the corpus (pinned, hashes checked) and the model (22.6 MiB). \`--model-from <folder>\` reuses a data folder that already holds the model. \`--only search,update\` skips blocks. The benchmark code is in [bench](bench) and is not part of the package.
`;

/** The whole file, from the parsed result files (sorted by name). */
export function renderReport(results) {
  const sorted = [...results].sort((a, b) => a.label.localeCompare(b.label));
  const out = [
    INTRO.trimEnd(),
    '## Machines',
    machineSection(sorted),
    '## The budget (cache off, read from SQLite)',
    `The size-by-size tables of this file were measured with the vector cache **off** (\`DOWSE_VECTOR_CACHE=off\`, vectors read from SQLite), so that they keep one meaning at every size. The cache has its own comparison below. A fresh-process search at most ${(BUDGET_MS / 1000).toFixed(1)} s at the median at 100,000 chunks in hybrid and semantic mode and at 250,000 in keyword mode. "Worst median" is the highest median of the repeats of that cell.`,
    budgetSection(sorted),
  ];
  const withCache = cacheSection(sorted);
  if (withCache) {
    out.push(
      '## The vector cache, on and off',
      'One index of 100,000 chunks per system. The same fresh-process searches with the cache on and off, interleaved (on, off, on, off, ...), 3 warm-ups per arm and then 60 pairs. Improvement is 1 minus the median with the cache over the median without it. The rule for keeping the cache is in [0008](docs/decisions/0008-vector-cache.md).',
      withCache,
      '### The budget with the cache on',
      cacheBudgetSection(sorted),
      '### Cost of the cache',
      cacheCostSection(sorted),
    );
  }
  for (const r of sorted) {
    out.push(
      `## ${r.label}`,
      `Profile \`${r.profile}\`. Values separated by " / " are the repeats of the same block, run one after the other.`,
      '### Fresh-process search time (cache off)',
      searchSection(r),
      '### Phases of one search (ms, median, cache off)',
      phaseSection(r),
      '### Memory (cache off) and disk',
      memoryDiskSection(r),
      '### Index speed, re-indexing and the watcher',
      indexSection(r),
      '### Install and first run',
      installSection(r),
    );
  }
  return `${out.join('\n\n')}\n`;
}

/** The cache-on medians at the budget size, against the budget. Empty when no file has the block. */
export function cacheBudgetSection(results) {
  const rows = [];
  for (const r of results) {
    const block = r.cacheAB;
    if (!block) continue;
    for (const [mode, m] of Object.entries(block.modes)) {
      rows.push([
        `\`${r.label}\``,
        mode,
        n(block.chunks),
        `${ms(m.on.median)} ms`,
        m.on.median <= BUDGET_MS ? 'met' : 'missed',
        largestPhase(m.on.phases),
      ]);
    }
  }
  if (rows.length === 0) return '';
  return table(
    ['File', 'Mode', 'Chunks', 'Median with the cache', 'Budget', 'Largest step with the cache'],
    rows,
  );
}

/** Cache file size and peak memory, from the interleaved block. */
export function cacheCostSection(results) {
  const rows = [];
  for (const r of results) {
    const block = r.cacheAB;
    if (!block) continue;
    rows.push([
      `\`${r.label}\``,
      n(block.chunks),
      n(block.cacheBytes),
      `${mib(block.peakRssMiB.off)} / ${mib(block.peakRssMiB.on)}`,
    ]);
  }
  if (rows.length === 0) return '';
  return table(
    [
      'File',
      'Chunks',
      'Cache file (bytes)',
      'Peak memory of a semantic search without / with (MiB)',
    ],
    rows,
  );
}

/** The cache on and off at 100,000 chunks, from the interleaved block. Empty when there is none. */
export function cacheSection(results) {
  const rows = [];
  for (const r of results) {
    const block = r.cacheAB;
    if (!block) continue;
    for (const [mode, m] of Object.entries(block.modes)) {
      const flag = m.on.unstable || m.off.unstable ? ' (unstable)' : '';
      rows.push(
        `| ${r.label} | ${mode} | ${block.chunks.toLocaleString('en-US')} | ${m.off.median.toFixed(0)} | ${m.on.median.toFixed(0)} | ${(m.improvement * 100).toFixed(1)} %${flag} | ${m.off.p95.toFixed(0)} / ${m.on.p95.toFixed(0)} | ${m.off.phases.readVectors ?? '-'} / ${m.on.phases.readVectors ?? '-'} |`,
      );
    }
  }
  if (rows.length === 0) return '';
  const head =
    '| System | Mode | Chunks | Median without (ms) | Median with (ms) | Improvement | p95 without / with (ms) | Reading vectors without / with (ms) |\n| --- | --- | --- | --- | --- | --- | --- | --- |';
  return `${head}\n${rows.join('\n')}`;
}

/** The budget table alone, plus the cache comparison, for a job summary. */
export function renderSummary(results) {
  const sorted = [...results].sort((a, b) => a.label.localeCompare(b.label));
  const cache = cacheSection(sorted);
  return (
    `## Fresh-process search against the budget\n\n${budgetSection(sorted)}\n` +
    (cache ? `\n## Vector cache on and off, interleaved\n\n${cache}\n` : '')
  );
}

export function readResults(folder) {
  return readdirSync(folder)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(folder, f), 'utf8')));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === import.meta.filename &&
  process.argv[2] === '--summary'
) {
  process.stdout.write(renderSummary(readResults(path.resolve(process.argv[3]))));
} else if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const folder = path.resolve(process.argv[2] ?? path.join(repoRoot, 'bench', 'results'));
  const output = path.resolve(process.argv[3] ?? path.join(repoRoot, 'BENCHMARKS.md'));
  writeFileSync(output, renderReport(readResults(folder)));
  console.log(`wrote ${output}`);
}
