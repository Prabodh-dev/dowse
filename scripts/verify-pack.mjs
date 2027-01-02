// Packs the project, installs the tarball into a throwaway prefix with plain npm, and then drives
// the installed `dowse` binary end to end with DOWSE_HOME pointing at a temporary folder:
// version, index, search, ignore rules, status, re-index after an edit and a delete, forget.
// Exits non-zero with a clear message on the first mismatch.
import { execSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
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

/** Total size in bytes of a folder, following nothing but real files. */
function folderBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += folderBytes(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

/**
 * Upper limit for node_modules after a plain npm install, in MiB. Measured on Linux x64: 759 MiB
 * with the GPU libraries and 512 MiB without. The limit only catches accidental growth.
 */
const MAX_INSTALLED_MIB = 1000;

/**
 * Packages whose install scripts may run. onnxruntime-node downloads GPU libraries on Linux x64,
 * protobufjs only prints a message.
 */
const ALLOWED_INSTALL_SCRIPTS = ['onnxruntime-node', 'protobufjs'];

/** The environment npm runs in, with a preload that records the host of every request. */
function tracedEnv(hostsFile, extra = {}) {
  const preload = join(root, 'scripts', 'runtime', 'trace-hosts.cjs').replaceAll('\\', '/');
  return {
    ...process.env,
    ...extra,
    DOWSE_TRACE_HOSTS: hostsFile,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require=${preload}`.trim(),
  };
}

/** The set of host names the trace recorded. Compare with .has(), whole names only. */
function requestedHosts(file) {
  if (!existsSync(file)) return new Set();
  return new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean));
}

/** The host whose request means the GPU libraries were downloaded. */
const NUGET_HOST = 'api.nuget.org';

/** Names of the installed packages that have a preinstall, install or postinstall script. */
function installScriptPackages(modulesDir) {
  const names = new Set();
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'bin' || entry.name === 'dist' || entry.name === 'lib') continue;
        visit(full);
      } else if (entry.name === 'package.json') {
        try {
          const pkg = JSON.parse(readFileSync(full, 'utf8'));
          if (pkg.name && ['preinstall', 'install', 'postinstall'].some((n) => pkg.scripts?.[n])) {
            names.add(pkg.name);
          }
        } catch {
          /* not a package manifest */
        }
      }
    }
  };
  visit(modulesDir);
  return [...names].sort();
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

  // What is in the tarball: the built command line, and none of the folders of the repository that
  // are not part of the package.
  const listing = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8', maxBuffer: 64 << 20 });
  check(listing.status === 0, `could not list the tarball: ${listing.stderr}`);
  const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
  check(entries.includes('package/dist/cli.js'), 'the tarball has no dist/cli.js');
  for (const folder of ['bench', 'docs', 'tests', 'spikes', 'src', 'scripts', 'eval']) {
    check(
      !entries.some((e) => e.startsWith(`package/${folder}/`)),
      `the tarball contains the ${folder} folder`,
    );
  }
  const head = spawnSync('tar', ['-xOzf', tarball, 'package/dist/cli.js'], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  });
  check(
    head.status === 0 && head.stdout.startsWith('#!/usr/bin/env node\n'),
    'dist/cli.js in the tarball does not start with the node shebang',
  );
  console.log(`ok: the tarball holds dist/cli.js (with the shebang) and ${entries.length} files`);

  // Plain npm, no flags that skip install scripts. This is what `npm install -g dowse` does. Every
  // HTTP(S) request npm and its install scripts make is recorded (scripts/runtime/trace-hosts.cjs).
  const hostsFile = join(work, 'install-hosts.txt');
  const npmOut = sh(
    `npm install --prefix "${prefix}" --no-audit --no-fund --loglevel=http "${tarball}"`,
    work,
    tracedEnv(hostsFile),
  );
  check(!/gyp/i.test(npmOut), 'npm ran node-gyp while installing the tarball');
  const sqliteDir = join(prefix, 'node_modules', 'better-sqlite3');
  check(existsSync(sqliteDir), 'better-sqlite3 was not installed');
  check(!existsSync(join(sqliteDir, 'build')), 'better-sqlite3 was compiled during npm install');

  const onnxDir = join(prefix, 'node_modules', 'onnxruntime-node');
  check(existsSync(onnxDir), 'onnxruntime-node was not installed');
  check(!existsSync(join(onnxDir, 'build')), 'onnxruntime-node was compiled during npm install');
  const modulesDir = join(prefix, 'node_modules');
  const installedMiB = folderBytes(modulesDir) / 1048576;
  console.log(
    `ok: plain npm install worked, no compiler ran; node_modules is ${installedMiB.toFixed(0)} MiB`,
  );
  check(
    installedMiB < MAX_INSTALLED_MIB,
    `node_modules is ${installedMiB.toFixed(0)} MiB, the limit is ${MAX_INSTALLED_MIB} MiB`,
  );

  // Only these packages may run an install script. A new dependency that runs one fails here.
  const scripts = installScriptPackages(modulesDir);
  const unexpected = scripts.filter((name) => !ALLOWED_INSTALL_SCRIPTS.includes(name));
  check(
    unexpected.length === 0,
    `unexpected install scripts: ${unexpected.join(', ')} (allowed: ${ALLOWED_INSTALL_SCRIPTS.join(', ')})`,
  );
  console.log(`ok: install scripts exist only in ${scripts.join(', ')}`);

  // Nothing but the npm registry may be contacted, with one known exception: on Linux x64 the
  // install script of onnxruntime-node downloads GPU libraries from NuGet (see the README).
  const linuxX64 = process.platform === 'linux' && process.arch === 'x64';
  const hosts = requestedHosts(hostsFile);
  const allowed = new Set(['registry.npmjs.org', ...(linuxX64 ? [NUGET_HOST] : [])]);
  // A request whose host the trace could not read is reported, not failed: it cannot be told apart
  // from a registry request, and a wrong failure here would block the required Package jobs.
  const stray = [...hosts].filter((host) => host !== 'unknown' && !allowed.has(host));
  check(stray.length === 0, `npm install contacted unexpected hosts: ${stray.join(', ')}`);
  if (hosts.has('unknown'))
    console.log('NOTE: some install requests had a host the trace could not read');
  const cuda = join(onnxDir, 'bin', 'napi-v6', 'linux', 'x64', 'libonnxruntime_providers_cuda.so');
  check(
    existsSync(cuda) === hosts.has(NUGET_HOST),
    'the GPU libraries and the NuGet request do not match each other',
  );
  if (existsSync(cuda)) {
    const mib = (statSync(cuda).size / 1048576).toFixed(0);
    console.log(
      `NOTE: on Linux x64 the onnxruntime-node install script downloaded GPU libraries from NuGet (${mib} MiB for one file). ` +
        'dowse does not use them. Setting ONNXRUNTIME_NODE_INSTALL=skip before npm install avoids the download.',
    );
    // The opt-out the README promises has to work.
    const skipPrefix = join(work, 'prefix-skip');
    const skipHosts = join(work, 'install-hosts-skip.txt');
    sh(
      `npm install --prefix "${skipPrefix}" --no-audit --no-fund "${tarball}"`,
      work,
      tracedEnv(skipHosts, { ONNXRUNTIME_NODE_INSTALL: 'skip' }),
    );
    check(
      !requestedHosts(skipHosts).has(NUGET_HOST),
      'ONNXRUNTIME_NODE_INSTALL=skip still contacted NuGet',
    );
    check(
      !existsSync(
        join(
          skipPrefix,
          'node_modules',
          'onnxruntime-node',
          'bin',
          'napi-v6',
          'linux',
          'x64',
          'libonnxruntime_providers_cuda.so',
        ),
      ),
      'ONNXRUNTIME_NODE_INSTALL=skip still installed the GPU libraries',
    );
    const skipMiB = folderBytes(join(skipPrefix, 'node_modules')) / 1048576;
    console.log(
      `ok: with ONNXRUNTIME_NODE_INSTALL=skip nothing is downloaded and node_modules is ${skipMiB.toFixed(0)} MiB`,
    );
    rmSync(skipPrefix, { recursive: true, force: true });
  } else {
    console.log(
      `ok: the npm install contacted only ${[...hosts].join(', ')}; no GPU libraries were downloaded`,
    );
  }

  const binName = process.platform === 'win32' ? 'dowse.cmd' : 'dowse';
  const bin = join(prefix, 'node_modules', '.bin', binName);
  const home = join(work, 'home');
  const tree = join(work, 'tree');
  const traceFile = join(work, 'native-trace.jsonl');
  const preload = join(root, 'scripts', 'trace-native.cjs').replaceAll('\\', '/');
  const env = {
    ...process.env,
    DOWSE_HOME: home,
    DOWSE_TRACE_FILE: traceFile,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require=${preload}`.trim(),
  };
  delete env.DOWSE_DEBUG;

  /** Runs the installed binary. Arguments here never contain double quotes or spaces. */
  const dowse = (...args) => sh(`"${bin}" ${args.join(' ')}`, work, env);
  /** Like dowse(), but returns the exit code and output instead of throwing. */
  const dowseStatus = (...args) =>
    spawnSync(`"${bin}" ${args.join(' ')}`, { cwd: work, env, encoding: 'utf8', shell: true });
  const search = (word) => JSON.parse(dowse('search', '--mode', 'keyword', word, '--json'));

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

  // Model commands on a machine with no model: no network, no model, a clear answer.
  let out = dowse('model', 'status');
  check(
    /minilm .*not installed/.test(out),
    `model status should say minilm is not installed:\n${out}`,
  );
  check(
    out.includes('The index uses: no model yet'),
    `model status should say no model is in use:\n${out}`,
  );
  const semantic = dowseStatus('search', '--mode', 'semantic', 'anything');
  check(
    semantic.status === 1,
    `semantic search without a model should exit 1, got ${semantic.status}`,
  );
  check(
    /no embedding model is installed.*dowse model download/.test(semantic.stderr),
    `semantic search without a model should name the command to run:\n${semantic.stderr}`,
  );
  console.log('ok: model status and semantic search say clearly that no model is installed');

  // A clean setup: nothing is wrong, and the document readers work from the installed package.
  const doctor = JSON.parse(dowse('doctor', '--json'));
  check(
    doctor.ok === true,
    `doctor found a problem on a clean setup:\n${JSON.stringify(doctor, null, 2)}`,
  );
  const docCheck = doctor.checks.find((c) => c.id === 'documents');
  check(docCheck?.status === 'ok', `doctor: the document readers failed:\n${docCheck?.message}`);
  console.log('ok: doctor --json found nothing wrong and read its built-in PDF and Word samples');

  out = dowse('status');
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

  // One PDF and one Word document, indexed and searched through the installed binary.
  const docTree = join(work, 'documents');
  mkdirSync(docTree, { recursive: true });
  const fixtures = join(root, 'tests', 'fixtures', 'documents');
  for (const name of ['report.pdf', 'headings.docx', 'scanned.pdf']) {
    writeFileSync(join(docTree, name), readFileSync(join(fixtures, name)));
  }
  out = dowse('index', '--no-embed', '--verbose', `"${docTree}"`);
  check(
    /added 2, updated 0, unchanged 0, removed 0/.test(out),
    `documents were not indexed:\n${out}`,
  );
  check(
    /skipped 1: no text layer \(scanned\) 1/.test(out) && out.includes('scanned.pdf'),
    `the scanned PDF should be skipped and named:\n${out}`,
  );
  const pdfHits = search('wheelchairs');
  check(pdfHits.length === 1, `expected 1 hit for the PDF word, got ${pdfHits.length}`);
  check(
    pdfHits[0].path === 'report.pdf' &&
      pdfHits[0].location?.kind === 'page' &&
      pdfHits[0].location.page === 1 &&
      pdfHits[0].startLine === null,
    `unexpected PDF hit: ${JSON.stringify(pdfHits[0])}`,
  );
  const docxHits = search('scaffolding');
  check(
    docxHits.length === 1 &&
      docxHits[0].path === 'headings.docx' &&
      docxHits[0].location?.kind === 'heading' &&
      docxHits[0].location.path.join(' > ') === 'Budget > Q2',
    `unexpected docx hit: ${JSON.stringify(docxHits[0])}`,
  );
  out = dowse('search', '--mode', 'keyword', 'wheelchairs');
  check(/report\.pdf p\. 1 /.test(out), `the PDF result should say its page:\n${out}`);
  out = dowse('search', '--mode', 'keyword', 'scaffolding');
  check(
    /headings\.docx > Budget > Q2 /.test(out),
    `the Word result should say its heading path:\n${out}`,
  );
  console.log('ok: a PDF (page 1) and a Word document (Budget > Q2) were indexed and found');
  out = dowse('forget', `"${docTree}"`);
  check(out.includes('Removed'), `forget printed:\n${out}`);

  // Keyword-only use must never load the ONNX runtime, only the SQLite binding.
  const traced = readFileSync(traceFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => JSON.parse(line));
  check(
    traced.some((file) => /better[-_]sqlite3/.test(file)),
    'the trace did not see better-sqlite3 load, so the trace itself may be broken',
  );
  check(
    !traced.some((file) => /onnxruntime/i.test(file)),
    `a keyword-only command loaded the ONNX runtime: ${traced.filter((f) => /onnxruntime/i.test(f)).join(', ')}`,
  );
  console.log(
    `ok: keyword commands loaded ${traced.length} native addon(s), none of them the ONNX runtime`,
  );

  console.log('verify-pack: all checks passed');
} finally {
  rmSync(work, { recursive: true, force: true });
}
