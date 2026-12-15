// Spike C (install): can better-sqlite3 be installed and loaded on this OS with install scripts
// disabled, i.e. using only the prebuilt binary shipped in the package and no compiler? Records
// which native file was loaded (prebuilds/ or build/), both for a scratch install with scripts
// disabled and for the frozen install in this folder.
// Also records whether node:sqlite loads without a flag and which warnings it prints.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeResult } from './lib.mjs';

const version = process.env.DOWSE_SPIKE_BSQL_VERSION ?? '13.2.0';
const dir = mkdtempSync(join(tmpdir(), 'dowse-sqlite-probe-'));
const shell = process.platform === 'win32';
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', shell, ...opts });

// Keep local install paths out of the committed result files.
const scrub = (text) => text.split(process.execPath).join('node');

// Opens a database through better-sqlite3 as resolved from `cwd`, in a child process (a crash
// there must not take the probe down), and reports which native file was really loaded.
const LOAD_CODE = `
const path = require('node:path');
const fs = require('node:fs');
const D = require('better-sqlite3');
const d = new D(':memory:');
const options = d.pragma('compile_options').map((r) => r.compile_options);
d.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
const root = path.dirname(require.resolve('better-sqlite3/package.json'));
const file = Object.keys(require.cache).find((k) => k.endsWith('.node'));
const rel = file ? path.relative(root, file).split(path.sep).join('/') : null;
console.log(JSON.stringify({
  sqlite: d.prepare('select sqlite_version() v').get().v,
  fts5: options.includes('ENABLE_FTS5'),
  loadedFrom: rel === null ? null : rel.startsWith('prebuilds/') ? 'prebuilds' : rel.startsWith('build/') ? 'build' : 'other',
  loadedFile: rel,
  buildDirPresent: fs.existsSync(path.join(root, 'build')),
}));
`;

function loadCheck(cwd) {
  const load = spawnSync(process.execPath, ['-e', LOAD_CODE], { cwd, encoding: 'utf8' });
  const res = { loads: load.status === 0, exitStatus: load.status, exitSignal: load.signal };
  if (load.status === 0) Object.assign(res, JSON.parse(load.stdout));
  else res.loadError = scrub(load.stderr).split('\n').filter(Boolean).slice(0, 5).join('\n');
  return res;
}

const out = { betterSqlite3: { version }, nodeSqlite: {} };
try {
  writeFileSync(join(dir, 'package.json'), '{"name":"probe","private":true}\n');
  const t0 = performance.now();
  const add = run('pnpm', ['add', `better-sqlite3@${version}`, '--ignore-scripts']);
  out.betterSqlite3.installWithoutScripts = {
    ok: add.status === 0,
    ms: Math.round(performance.now() - t0),
    stderrTail: add.status === 0 ? '' : add.stderr.split('\n').slice(-5).join('\n'),
  };
  Object.assign(out.betterSqlite3, loadCheck(dir));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// The copy installed by `pnpm install --frozen-lockfile` in this folder, with default settings.
// This is the path that must not compile anything.
out.betterSqlite3.spikesInstall = loadCheck(import.meta.dirname);

// node:sqlite without any flag.
const noFlag = spawnSync(
  process.execPath,
  [
    '-e',
    "const s=require('node:sqlite');const d=new s.DatabaseSync(':memory:');d.exec('CREATE VIRTUAL TABLE t USING fts5(x)');console.log('ok '+d.prepare('select sqlite_version() v').get().v)",
  ],
  { encoding: 'utf8' },
);
out.nodeSqlite.withoutFlag = {
  exitCode: noFlag.status,
  fts5Error: /no such module: fts5/.test(noFlag.stderr) ? 'no such module: fts5' : null,
  stdout: noFlag.stdout.trim(),
  stderrFirstLines: scrub(noFlag.stderr).split('\n').filter(Boolean).slice(0, 3).join('\n'),
};
const withFlag = spawnSync(
  process.execPath,
  ['--experimental-sqlite', '-e', "require('node:sqlite');console.log('ok')"],
  { encoding: 'utf8' },
);
out.nodeSqlite.withExperimentalSqliteFlag = {
  exitCode: withFlag.status,
  stdout: withFlag.stdout.trim(),
  stderrFirstLines: scrub(withFlag.stderr).split('\n').filter(Boolean).slice(0, 3).join('\n'),
};
writeResult('sqlite-install', out, `-node${process.versions.node}`);
