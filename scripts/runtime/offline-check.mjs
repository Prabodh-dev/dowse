// Embeds a few real chunks with every network call blocked, once per runtime option, using the
// folders run-option.mjs installed. Models must already be on disk.
//
//   node scripts/runtime/offline-check.mjs <work-folder> <DOWSE_HOME> <chunks.jsonl> <result.json>
//
// Same two barriers as scripts/model-e2e.mjs: block-network.cjs (every connection attempt throws,
// also inside worker threads) and unroutable proxy variables. The result file records, per option
// and Node version, whether the single-thread and the worker pool run worked. Exits 0 either way.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [work, home, chunksFile, resultFile] = process.argv.slice(2);
if (!resultFile) {
  console.error('usage: see the top of offline-check.mjs');
  process.exit(2);
}
const root = path.resolve(import.meta.dirname, '..', '..');
const preload = path.join(root, 'scripts', 'block-network.cjs').replaceAll('\\', '/');
const small = mkdtempSync(path.join(tmpdir(), 'dowse-offline-'));
const smallChunks = path.join(small, 'chunks.jsonl');
writeFileSync(
  smallChunks,
  readFileSync(chunksFile, 'utf8').split('\n').filter(Boolean).slice(0, 24).join('\n') + '\n',
);

const env = { ...process.env };
env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${preload}`.trim();
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy']) {
  env[name] = 'http://127.0.0.1:9';
}
env.NODE_USE_ENV_PROXY = '1';

const results = { node: process.version, options: {} };
for (const option of ['transformers', 'onnxruntime-node', 'onnxruntime-web']) {
  const bench = path.join(work, option, 'bench', 'bench.mjs');
  const entry = {};
  for (const phase of ['single', 'pool']) {
    const out = path.join(small, `${option}-${phase}.json`);
    const run = spawnSync(
      process.execPath,
      [
        bench,
        '--option',
        option,
        '--model',
        'minilm',
        '--phase',
        phase,
        '--home',
        home,
        '--chunks',
        smallChunks,
        '--out',
        out,
      ],
      { cwd: path.dirname(bench), env, encoding: 'utf8' },
    );
    entry[phase] =
      run.status === 0
        ? 'ok'
        : `failed: ${run.stderr.split('\n').find((l) => /Error|blocked/.test(l)) ?? run.status}`;
  }
  results.options[option] = entry;
  console.log(`${option} (node ${process.version}): single ${entry.single}, pool ${entry.pool}`);
}
writeFileSync(resultFile, `${JSON.stringify(results, null, 2)}\n`);
rmSync(small, { recursive: true, force: true });
