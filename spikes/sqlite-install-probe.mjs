// Spike C (install): can better-sqlite3 be installed and loaded on this OS with install scripts
// disabled, i.e. using only the prebuilt binary shipped in the package and no compiler?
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
  const code =
    "const D=require('better-sqlite3');const d=new D(':memory:');" +
    "const o=d.pragma('compile_options').map(r=>r.compile_options);" +
    "d.exec('CREATE VIRTUAL TABLE t USING fts5(x)');" +
    "console.log(JSON.stringify({sqlite:d.prepare('select sqlite_version() v').get().v,fts5:o.includes('ENABLE_FTS5')}))";
  const load = run(process.execPath, ['-e', code], { shell: false });
  out.betterSqlite3.loadsWithoutBuildScripts = load.status === 0;
  out.betterSqlite3.exitStatus = load.status;
  out.betterSqlite3.exitSignal = load.signal;
  if (load.status === 0) Object.assign(out.betterSqlite3, JSON.parse(load.stdout));
  else out.betterSqlite3.loadError = load.stderr.split('\n').filter(Boolean).slice(0, 5).join('\n');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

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
