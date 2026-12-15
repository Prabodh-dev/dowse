// Builds the markdown results tables from spikes/results/*.json.
//   node report.mjs                       print to stdout (reads spikes/results)
//   node report.mjs --dir <path> [--dir ...]  read result files from one or more other folders
//   node report.mjs --write               replace the block between the results markers in the decision doc
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { resultsDir } from './lib.mjs';

const START = '<!-- results:start -->';
const END = '<!-- results:end -->';
const docPath = resolve(import.meta.dirname, '..', 'docs', 'decisions', '0001-phase-0-spike.md');

const dirs = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--dir') {
    const d = argv[++i];
    if (!d) throw new Error('--dir needs a path');
    dirs.push(resolve(d));
  }
}
if (dirs.length === 0) dirs.push(resultsDir);

const repoRoot = resolve(import.meta.dirname, '..');
const results = dirs.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({
      file: relative(repoRoot, join(dir, f)).split('\\').join('/'),
      ...JSON.parse(readFileSync(join(dir, f), 'utf8')),
    })),
);
const files = results.map((r) => r.file);
const byKind = (kind) => results.filter((r) => r.spike === kind);
const cmpNode = (a, b) => a.env.node.localeCompare(b.env.node, undefined, { numeric: true });

const table = (headers, rows) =>
  [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(
      (r) => `| ${r.map((c) => (c === undefined || c === null ? 'n/a' : c)).join(' | ')} |`,
    ),
  ].join('\n');

const machine = (r) =>
  `${r.env.platform}/${r.env.arch}, ${r.env.cpuModel}, ${r.env.logicalCores} logical cores, ${r.env.totalMemMiB} MiB RAM, Node ${r.env.node}${r.env.ci ? ' (GitHub-hosted runner)' : ''}`;

const out = [];
out.push(`Result files read: ${files.map((f) => `\`${f}\``).join(', ')}.`, '');

// A. embeddings
for (const r of byKind('embeddings')) {
  out.push(`#### A. Embeddings on CPU: ${r.env.platform}`, '', `Machine: ${machine(r)}.`, '');
  out.push(
    table(
      [
        'Model',
        'dtype',
        'Disk (MiB)',
        'Download + first load (ms)',
        'Cold load (ms)',
        'Warm load (ms)',
        '1 thread (chunks/s)',
        'Workers (chunks/s)',
        'Peak RSS 1 thread (MiB)',
        'Peak RSS workers (MiB)',
        'Offline load',
        'Tiny check (top-1 of 12)',
      ],
      r.cases.map((c) => [
        c.modelId.replace('Xenova/', ''),
        c.dtype,
        c.download?.diskMiB,
        c.download?.downloadAndFirstLoadMs,
        c.bench?.coldLoadMs,
        c.bench?.warmLoadMs,
        c.bench?.singleThread?.chunksPerSecond,
        c.workers?.workers
          ? `${c.workers.workers.chunksPerSecond} (${c.workers.workers.count} workers)`
          : undefined,
        c.bench?.processPeakRssMiB,
        c.workers?.processPeakRssMiB,
        c.bench?.offlineLoadWorks ? 'works' : c.bench ? 'failed' : undefined,
        c.bench?.tinyQualityCheck
          ? `${c.bench.tinyQualityCheck.top1Correct}/${c.bench.tinyQualityCheck.queries}`
          : undefined,
      ]),
    ),
    '',
  );
  const sample = r.cases.find((c) => c.bench)?.bench?.corpus;
  if (sample) {
    out.push(
      `Corpus: ${sample.timedChunks} timed synthetic chunks of ${sample.wordsPerChunk} words, mean ${sample.meanTokens} tokens over ${sample.tokenStatsOverChunks} chunks, ${sample.truncatedAtMaxTokens} of them above the 256-token cap and therefore truncated. Batch size 8.`,
      '',
    );
  }
  out.push(
    'Quantised (q8) versus full precision (fp32) vectors for the same 32 chunks:',
    '',
    table(
      ['Model', 'Mean cosine fp32 vs q8', 'Min cosine fp32 vs q8'],
      r.quantDrift.map((d) => [
        d.modelId.replace('Xenova/', ''),
        d.meanCosineFp32VsQ8,
        d.minCosineFp32VsQ8,
      ]),
    ),
    '',
  );
}

// B. vector search
for (const r of byKind('vector-search')) {
  out.push(
    `#### B. Brute-force top-10 search: ${r.env.platform}`,
    '',
    `Machine: ${machine(r)}.`,
    '',
  );
  out.push(
    table(
      [
        'Vectors',
        'Data (MiB)',
        'Main thread p50 (ms)',
        'Main thread p99 (ms)',
        'Workers p50 (ms)',
        'Workers p99 (ms)',
        'Workers',
        'Same top-10',
        'Peak RSS after run (MiB)',
      ],
      r.results.map((x) => [
        x.vectors.toLocaleString('en-US'),
        x.vectorMiB,
        x.mainThread.p50Ms,
        x.mainThread.p99Ms,
        x.workers.p50Ms,
        x.workers.p99Ms,
        x.workers.count,
        x.workers.sameTopKAsMainThread ? 'yes' : 'NO',
        x.peakRssMiBAfterWorkerRun,
      ]),
    ),
    '',
    `${r.results[0]?.mainThread.queries} queries per cell after warm-up. Largest tested size with main-thread p50 at or under ${r.comfortableThresholdP50Ms} ms: ${r.largestTestedSizeWithMainThreadP50Within50Ms?.toLocaleString('en-US') ?? 'none'}.`,
    '',
  );
}

// C. SQLite
const installs = byKind('sqlite-install').sort(cmpNode);
if (installs.length > 0) {
  out.push('#### C. SQLite: which Node 22 versions work', '');
  const groups = new Map();
  for (const r of installs) groups.set(r.env.platform, [...(groups.get(r.env.platform) ?? []), r]);
  for (const [platform, rs] of groups) {
    out.push(
      `Platform ${platform}. "bs3" is better-sqlite3 ${rs[0].betterSqlite3.version}, installed with install scripts disabled (prebuilt binary only, no compiler).`,
      '',
    );
    out.push(
      table(
        [
          'Node',
          'bs3 installs',
          'bs3 opens a database (scratch install, scripts off)',
          'bs3 native file, frozen install',
          'node:sqlite without flag',
          'node:sqlite with --experimental-sqlite',
          'node:sqlite SQLite / FTS5',
        ],
        rs.map((r) => {
          const b = r.betterSqlite3;
          const n = r.nodeSqlite;
          return [
            r.env.node,
            b.installWithoutScripts.ok ? 'yes' : 'no',
            b.loads
              ? `yes (SQLite ${b.sqlite}, FTS5 ${b.fts5}, from ${b.loadedFrom ?? 'unknown'})`
              : `no (${b.exitSignal ?? `exit ${b.exitStatus}`})`,
            b.spikesInstall
              ? b.spikesInstall.loads
                ? `${b.spikesInstall.loadedFile}${b.spikesInstall.buildDirPresent ? ' (a build/ folder exists)' : ''}`
                : `does not load (${b.spikesInstall.exitSignal ?? `exit ${b.spikesInstall.exitStatus}`})`
              : 'not recorded',
            n.withoutFlag.exitCode === 0
              ? 'works, prints ExperimentalWarning'
              : n.withoutFlag.fts5Error
                ? 'loads, but FTS5 missing'
                : 'module not found',
            n.withExperimentalSqliteFlag.exitCode === 0 ? 'accepted' : 'rejected (unknown option)',
            n.withoutFlag.exitCode === 0
              ? n.withoutFlag.stdout.replace('ok ', '') + ' / yes'
              : n.withoutFlag.fts5Error
                ? 'no'
                : 'not measured',
          ];
        }),
      ),
      '',
    );
  }
}
for (const r of byKind('sqlite')) {
  out.push(
    `#### C. SQLite speed: ${r.env.platform}, Node ${r.env.node}`,
    '',
    `Machine: ${machine(r)}. ${r.rows.toLocaleString('en-US')} rows (${r.rowShape}); ${r.journal}.`,
    '',
  );
  out.push(
    table(
      [
        'Binding',
        'SQLite',
        'FTS5',
        'Insert plain table (ms)',
        'Insert FTS5 table (ms)',
        'FTS5 query p50 (ms)',
        'FTS5 query p99 (ms)',
        'DB file (MiB)',
      ],
      r.bindings.map((b) => [
        b.binding,
        b.sqliteVersion,
        b.fts5Works ? 'yes' : 'no',
        b.insertPlainTable?.ms,
        b.insertFts5Table?.ms,
        b.ftsQuery?.p50Ms,
        b.ftsQuery?.p99Ms,
        b.dbFileMiB,
      ]),
    ),
    '',
    `Warnings seen in-process: ${r.processWarnings.length > 0 ? r.processWarnings.map((w) => `\`${w}\``).join('; ') : 'none'}.`,
    '',
  );
}

const md = out.join('\n').trimEnd();
if (process.argv.includes('--write')) {
  const doc = readFileSync(docPath, 'utf8');
  const a = doc.indexOf(START);
  const b = doc.indexOf(END);
  if (a < 0 || b < 0) throw new Error('results markers not found in the decision doc');
  writeFileSync(docPath, `${doc.slice(0, a + START.length)}\n\n${md}\n\n${doc.slice(b)}`);
  console.log(`updated ${docPath}`);
} else {
  console.log(md);
}
