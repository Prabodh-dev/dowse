// End-to-end check of `dowse watch` with the real program and the real file system.
//
//   node scripts/watch-e2e.mjs [--stop sigint|file]
//
// Needs `pnpm build`. It starts `node dist/cli.js watch` as a child process on a temporary folder,
// changes files in that folder, and asks the index through `dowse search` in other processes.
// It checks that the index follows within 15 seconds, that a secret file and an ignored file never
// show up, that `dowse index` is refused while the watcher runs, and that stopping the watcher
// ends with exit code 0, no lock file, and a database that passes PRAGMA integrity_check.
//
// Stopping: on Linux and macOS the child gets SIGINT, the same signal as Ctrl+C. Node cannot send
// SIGINT to a child on Windows (child.kill ends the process at once, without letting it clean up),
// so there the child is asked to stop by a file: when the file named in DOWSE_WATCH_STOP_FILE
// exists, `dowse watch` stops the way it does for Ctrl+C. The same code path runs after either.
import Database from 'better-sqlite3';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const cli = path.resolve(import.meta.dirname, '..', 'dist', 'cli.js');
const stopArg = process.argv.indexOf('--stop');
const stopWith =
  stopArg !== -1 ? process.argv[stopArg + 1] : process.platform === 'win32' ? 'file' : 'sigint';
const LIMIT = 15_000;

const work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'dowse-e2e-')));
const root = path.join(work, 'notes');
const home = path.join(work, 'home');
const stopFile = path.join(work, 'stop-now');
mkdirSync(root);
mkdirSync(home);
const env = { ...process.env, DOWSE_HOME: home, DOWSE_DEBUG: '1' };
delete env.NODE_OPTIONS;

let checks = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  console.error(`FAIL: ${message}`);
  console.error('--- watcher output ---');
  console.error(output.join(''));
  cleanup();
  process.exit(1);
}

function ok(message) {
  checks++;
  console.log(`ok: ${message}`);
}

async function until(what, check) {
  const deadline = Date.now() + LIMIT;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) fail(`timed out after ${LIMIT} ms waiting for ${what}`);
    await sleep(100);
  }
}

function dowse(...args) {
  return spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
}

function search(word) {
  const res = dowse('search', '--mode', 'keyword', '--json', word);
  if (res.status !== 0) fail(`dowse search ${word} exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout)
    .map((hit) => hit.path)
    .sort();
}

async function expectFound(word, paths) {
  await until(`"${word}" to be found in ${JSON.stringify(paths)}`, () => {
    return JSON.stringify(search(word)) === JSON.stringify(paths);
  });
  ok(`"${word}" -> ${JSON.stringify(paths)}`);
}

function cleanup() {
  try {
    child.kill('SIGKILL');
  } catch {
    // Already gone.
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

writeFileSync(path.join(root, 'seed.txt'), 'seedword is in the first file');
writeFileSync(path.join(root, '.gitignore'), 'ignored.log\n');

const output = [];
const child = spawn(process.execPath, [cli, 'watch', '--no-embed', '--debounce', '200', root], {
  env: { ...env, ...(stopWith === 'file' ? { DOWSE_WATCH_STOP_FILE: stopFile } : {}) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => output.push(String(d)));
child.stderr.on('data', (d) => output.push(String(d)));
const exited = new Promise((resolve) =>
  child.on('exit', (code, signal) => resolve({ code, signal })),
);

await until('the watcher to start', () => output.join('').includes('Watching 1 folder'));
ok('the watcher started and indexed the folder first');
await expectFound('seedword', ['seed.txt']);

// Create, edit, rename, delete.
writeFileSync(path.join(root, 'created.txt'), 'harbourword lamp oil');
await expectFound('harbourword', ['created.txt']);
writeFileSync(path.join(root, 'created.txt'), 'harbourword beaconword on the tower');
await expectFound('beaconword', ['created.txt']);
await expectFound('lamp', []);
renameSync(path.join(root, 'created.txt'), path.join(root, 'renamed.txt'));
await expectFound('beaconword', ['renamed.txt']);
rmSync(path.join(root, 'renamed.txt'));
await expectFound('beaconword', []);

// A folder with a file in it, then the whole folder moved and removed.
mkdirSync(path.join(root, 'sub'));
writeFileSync(path.join(root, 'sub', 'inner.txt'), 'innerword');
await expectFound('innerword', ['sub/inner.txt']);
rmSync(path.join(root, 'sub'), { recursive: true, maxRetries: 10, retryDelay: 200 });
await expectFound('innerword', []);

// Secrets and ignored files must never appear. The marker file proves that the batch which saw
// them has been processed.
writeFileSync(path.join(root, '.env'), 'secretword=1');
writeFileSync(path.join(root, 'server.pem'), 'secretword');
writeFileSync(path.join(root, 'ignored.log'), 'ignoredword');
writeFileSync(path.join(root, 'marker.txt'), 'markerword');
await expectFound('markerword', ['marker.txt']);
writeFileSync(path.join(root, 'marker2.txt'), 'markertwoword');
await expectFound('markertwoword', ['marker2.txt']);
for (const word of ['secretword', 'ignoredword']) {
  if (search(word).length !== 0) fail(`${word} was indexed`);
  ok(`${word} never appears`);
}

// Another process cannot change the index while the watcher runs.
const index = dowse('index', root);
if (index.status !== 1 || !index.stderr.includes('a watcher is running')) {
  fail(`dowse index next to a watcher: exit ${index.status}, ${index.stderr}`);
}
ok('dowse index is refused while the watcher runs');
const status = dowse('status');
if (!/Watcher:\s+running \(process \d+/.test(status.stdout)) fail(`status: ${status.stdout}`);
ok('dowse status shows the watcher');

// Stop it.
if (stopWith === 'file') writeFileSync(stopFile, '');
else child.kill('SIGINT');
const result = await Promise.race([
  exited,
  sleep(LIMIT).then(() => ({ code: 'timeout', signal: null })),
]);
if (result.code !== 0) fail(`the watcher ended with ${JSON.stringify(result)}, not exit code 0`);
if (!output.join('').includes('Stopped.')) fail('the watcher did not say it stopped');
ok(`the watcher stopped with exit code 0 (${stopWith === 'file' ? 'stop file' : 'SIGINT'})`);

if (existsSync(path.join(home, 'watch.lock'))) fail('the lock file is still there');
ok('the lock file is gone');
const db = new Database(path.join(home, 'dowse.db'), { readonly: true });
const integrity = db.pragma('integrity_check');
db.close();
if (JSON.stringify(integrity) !== JSON.stringify([{ integrity_check: 'ok' }])) {
  fail(`integrity_check: ${JSON.stringify(integrity)}`);
}
ok('PRAGMA integrity_check is ok');
const after = search('markerword');
if (JSON.stringify(after) !== JSON.stringify(['marker.txt'])) fail(`after the stop: ${after}`);
ok('the index can be searched after the stop');
if (!dowse('status').stdout.match(/Watcher:\s+not running/)) fail('status after the stop');
ok('dowse status says the watcher is not running');
if (dowse('index', root).status !== 0) fail('dowse index after the stop');
ok('dowse index works again');

cleanup();
console.log(`watch-e2e: all ${checks} checks passed`);
