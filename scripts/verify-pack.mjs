// Packs the project, installs the tarball into a throwaway prefix with plain npm, and then drives
// the installed `dowse` binary end to end with DOWSE_HOME pointing at a temporary folder:
// version, index, search, ignore rules, status, re-index after an edit and a delete, forget.
// Exits non-zero with a clear message on the first mismatch.
import { execSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
// The native realpath returns the long spelling on Windows, matching what the installed binary stores.
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'dowse-pack-')));

function fail(message) {
  throw new Error(`verify-pack: ${message}`);
}

function check(condition, message) {
  if (!condition) fail(message);
}

function sh(command, cwd, env) {
  return execSync(command, {
    cwd,
    env: env ?? process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

try {
  const packDir = join(work, 'pack');
  const prefix = join(work, 'prefix');
  sh(`pnpm pack --pack-destination "${packDir}"`, root);
  const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
  check(tarballs.length === 1, `expected one tarball, found ${tarballs.length}`);
  const tarball = join(packDir, tarballs[0]);

  // Plain npm, no flags that skip install scripts. This is what `npm install -g dowse` does.
  const npmOut = sh(
    `npm install --prefix "${prefix}" --no-audit --no-fund --loglevel=http "${tarball}"`,
    work,
  );
  check(!/gyp/i.test(npmOut), 'npm ran node-gyp while installing the tarball');
  const sqliteDir = join(prefix, 'node_modules', 'better-sqlite3');
  check(existsSync(sqliteDir), 'better-sqlite3 was not installed');
  check(!existsSync(join(sqliteDir, 'build')), 'better-sqlite3 was compiled during npm install');

  const binName = process.platform === 'win32' ? 'dowse.cmd' : 'dowse';
  const bin = join(prefix, 'node_modules', '.bin', binName);
  const home = join(work, 'home');
  const tree = join(work, 'tree');
  const env = { ...process.env, DOWSE_HOME: home };
  delete env.DOWSE_DEBUG;

  /** Runs the installed binary. Arguments here never contain double quotes or spaces. */
  const dowse = (...args) => sh(`"${bin}" ${args.join(' ')}`, work, env);
  const search = (word) => JSON.parse(dowse('search', word, '--json'));

  const version = dowse('--version').trim();
  check(
    version === pkg.version,
    `installed dowse printed '${version}', package.json says '${pkg.version}'`,
  );
  console.log(`ok: --version printed ${version}`);

  // A sample tree: text and markdown, a nested .gitignore, node_modules and a fake .env.
  const files = {
    'notes/alpha.md':
      '# Alpha\n\nSome introduction text.\nThe kumquatzebra appears here on line four.\nAnd more text.\n',
    'notes/beta.txt': 'Plain notes about bicycles.\nSecond line.\n',
    '.gitignore': 'ignored/\n',
    'ignored/hidden.txt': 'ignoredpineapple should never be indexed\n',
    'sub/.gitignore': 'local.txt\n',
    'sub/local.txt': 'nestedignoredmango should never be indexed\n',
    'sub/other.txt': 'kept file in a nested folder\n',
    'node_modules/pkg/index.js': 'module.exports = "nodemodulesbanana";\n',
    '.env': 'FAKE_API_KEY=obviously-fake-value-not-a-secret\nnote=secretzucchini\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(tree, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }

  let out = dowse('status');
  check(
    out.includes('nothing yet'),
    `status on an empty setup should say nothing is indexed:\n${out}`,
  );

  out = dowse('index', `"${tree}"`);
  check(
    /added 5, updated 0, unchanged 0, removed 0/.test(out),
    `unexpected first index summary:\n${out}`,
  );
  console.log('ok: index added 5 files');

  const hits = search('kumquatzebra');
  check(hits.length === 1, `expected 1 hit for kumquatzebra, got ${hits.length}`);
  check(hits[0].path === 'notes/alpha.md', `hit path was '${hits[0].path}'`);
  check(
    hits[0].startLine <= 4 && hits[0].endLine >= 4,
    `line range ${hits[0].startLine}-${hits[0].endLine} misses line 4`,
  );
  console.log(`ok: search found notes/alpha.md lines ${hits[0].startLine}-${hits[0].endLine}`);

  for (const word of [
    'ignoredpineapple',
    'nestedignoredmango',
    'nodemodulesbanana',
    'secretzucchini',
  ]) {
    check(search(word).length === 0, `'${word}' was found, but its file must not be indexed`);
  }
  console.log('ok: ignored, nested-ignored, node_modules and .env files are not searchable');

  out = dowse('status');
  check(/Files:\s+5\b/.test(out), `status should show 5 files:\n${out}`);
  check(out.includes(home), 'status should show the data folder');

  out = dowse('index', `"${tree}"`);
  check(
    /added 0, updated 0, unchanged 5, removed 0/.test(out),
    `second index should change nothing:\n${out}`,
  );

  writeFileSync(
    join(tree, 'notes', 'beta.txt'),
    'Plain notes about bicycles.\nSecond line.\nA new line about persimmonquartz.\n',
  );
  out = dowse('index', `"${tree}"`);
  check(
    /added 0, updated 1, unchanged 4, removed 0/.test(out),
    `edit should update one file:\n${out}`,
  );
  check(search('persimmonquartz').length === 1, 'the edited file text was not searchable');
  console.log('ok: edited file was re-indexed');

  rmSync(join(tree, 'sub', 'other.txt'));
  out = dowse('index', `"${tree}"`);
  check(
    /added 0, updated 0, unchanged 4, removed 1/.test(out),
    `delete should remove one file:\n${out}`,
  );
  check(search('nested').length === 0, 'the deleted file is still searchable');
  console.log('ok: deleted file left the index');

  out = dowse('forget', `"${tree}"`);
  check(out.includes('Removed'), `forget printed:\n${out}`);
  check(search('kumquatzebra').length === 0, 'search still finds text after forget');
  out = dowse('status');
  check(/Files:\s+0\b/.test(out), `status after forget should show 0 files:\n${out}`);
  console.log('ok: forget emptied the index');

  console.log('verify-pack: all checks passed');
} finally {
  rmSync(work, { recursive: true, force: true });
}
