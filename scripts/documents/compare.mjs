// Compares the candidate libraries of docs/decisions/0006-documents-and-cli.md.
//
//   node scripts/documents/compare.mjs --out results.json [--label name] [--runs 5] [--only a,b]
//
// Needs `pnpm build` (the own docx reader is run from dist/). For every candidate it installs the
// library with plain `npm install` in an empty folder, looks at everything that was installed
// (licenses, install scripts, size), runs the fixtures of tests/fixtures/documents with it, and
// writes everything to the output file as JSON. Nothing here decides anything: the rule in the
// decision record does, and scripts/documents/choose.mjs applies it to the output.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const fixtures = path.join(root, 'tests', 'fixtures', 'documents');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const outFile = arg('--out', 'documents-compare.json');
const label = arg('--label', `node-${process.versions.node.split('.')[0]}`);
const runs = Number(arg('--runs', '5'));
const only = arg('--only', '')?.split(',').filter(Boolean) ?? [];
const isWindows = process.platform === 'win32';

/** What each candidate is, how it is installed and which documents it reads. */
const CANDIDATES = [
  { name: 'pdfjs-dist', format: 'pdf', install: ['pdfjs-dist'] },
  { name: 'unpdf', format: 'pdf', install: ['unpdf'] },
  // mammoth twice: its HTML conversion (the best it does for text) and its raw text function.
  { name: 'mammoth', format: 'docx', install: ['mammoth'] },
  { name: 'mammoth-raw', format: 'docx', install: ['mammoth'] },
  { name: 'own-docx', format: 'docx', install: ['fflate'] },
].filter((c) => only.length === 0 || only.includes(c.name));

const ALLOWED = new Set([
  'MIT',
  'APACHE-2.0',
  'BSD',
  'BSD-2-CLAUSE',
  'BSD-3-CLAUSE',
  'ISC',
  '0BSD',
]);

function npm(args, cwd, extraEnv = {}) {
  return spawnSync(isWindows ? 'npm.cmd' : 'npm', args, {
    cwd,
    encoding: 'utf8',
    shell: isWindows,
    env: { ...process.env, ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
  });
}

function licenseOf(dir, pkg) {
  let value = pkg.license ?? pkg.licenses;
  if (Array.isArray(value)) value = value.map((l) => l.type ?? l).join(' OR ');
  if (value && typeof value === 'object') value = value.type;
  if (typeof value === 'string' && value !== '') return value;
  for (const name of readdirSync(dir)) {
    if (/^licen[cs]e/i.test(name)) {
      const text = readFileSync(path.join(dir, name), 'utf8').slice(0, 2000);
      if (/Permission is hereby granted, free of charge/i.test(text))
        return 'MIT (from the license file)';
      if (/Apache License/i.test(text)) return 'Apache-2.0 (from the license file)';
      if (/Redistribution and use in source and binary forms/i.test(text))
        return 'BSD (from the license file)';
      return 'unreadable license file';
    }
  }
  return 'none';
}

function licenseAllowed(expression) {
  const cleaned = expression
    .replace(/\(from the license file\)/i, '')
    .replace(/[()]/g, ' ')
    .trim()
    .toUpperCase();
  if (cleaned === '') return false;
  const normalised = (s) => s.trim().replace(/^SEE LICENSE IN .*/, 'NONE');
  if (/\sAND\s/.test(cleaned))
    return cleaned.split(/\sAND\s/).every((part) => licenseAllowed(part));
  return cleaned.split(/\sOR\s|\/|,/).some((part) => ALLOWED.has(normalised(part)));
}

/** Every package under node_modules, with its license and install scripts, and the total size. */
function scanInstall(dir) {
  const packages = [];
  let bytes = 0;
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else {
        bytes += lstatSync(full).size;
        if (
          entry.name === 'package.json' &&
          path.basename(path.dirname(path.dirname(full))) !== '.bin'
        ) {
          try {
            const pkg = JSON.parse(readFileSync(full, 'utf8'));
            const packageDir = path.dirname(full);
            if (!pkg.name || !/node_modules/.test(packageDir)) continue;
            // package.json files inside a package (fixtures, nested folders of type markers) have no name or
            // sit below another package's own folder; only folders directly under node_modules count.
            const parent = path.basename(path.dirname(packageDir));
            const grand = path.basename(path.dirname(path.dirname(packageDir)));
            const direct =
              parent === 'node_modules' || (grand === 'node_modules' && parent.startsWith('@'));
            if (!direct) continue;
            const scripts = Object.keys(pkg.scripts ?? {}).filter((s) =>
              ['preinstall', 'install', 'postinstall'].includes(s),
            );
            packages.push({
              name: pkg.name,
              version: pkg.version,
              license: licenseOf(packageDir, pkg),
              installScripts: scripts,
              bindingGyp: existsSync(path.join(packageDir, 'binding.gyp')),
              nativeBinaries: readdirSyncSafe(packageDir).some((n) => n.endsWith('.node')),
            });
          } catch {
            // Not a package manifest we can read.
          }
        }
      }
    }
  };
  walk(path.join(dir, 'node_modules'));
  return { packages, bytes };
}

function readdirSyncSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function installCandidate(candidate) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), `dowse-doc-${candidate.name}-`)));
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0', private: true }),
  );
  const install = npm(
    [
      'install',
      ...candidate.install,
      '--no-audit',
      '--no-fund',
      '--foreground-scripts',
      '--loglevel=http',
    ],
    dir,
  );
  const log = `${install.stdout}\n${install.stderr}`;
  const hosts = [...new Set([...log.matchAll(/https?:\/\/([^/\s:]+)/g)].map((m) => m[1]))].sort();
  const scan = install.status === 0 ? scanInstall(dir) : { packages: [], bytes: 0 };
  const audit = npm(['audit', '--omit=dev', '--json'], dir);
  let high = null;
  try {
    const counts = JSON.parse(audit.stdout).metadata?.vulnerabilities;
    high = counts ? (counts.high ?? 0) + (counts.critical ?? 0) : null;
  } catch {
    high = null;
  }
  const ranScripts = scan.packages.filter((p) => p.installScripts.length > 0);
  const licensesBad = scan.packages.filter((p) => !licenseAllowed(p.license));
  return {
    dir,
    install: {
      exitCode: install.status,
      hosts,
      packages: scan.packages.length,
      installedBytes: scan.bytes,
      packagesWithInstallScripts: ranScripts.map(
        (p) => `${p.name}@${p.version}: ${p.installScripts.join(',')}`,
      ),
      packagesWithBindingGyp: scan.packages.filter((p) => p.bindingGyp).map((p) => p.name),
      packagesWithNativeBinaries: scan.packages.filter((p) => p.nativeBinaries).map((p) => p.name),
      licenses: Object.fromEntries(
        Object.entries(
          scan.packages.reduce(
            (acc, p) => ({ ...acc, [p.license]: [...(acc[p.license] ?? []), p.name] }),
            {},
          ),
        ).map(([k, v]) => [k, v.length > 6 ? `${v.length} packages` : v]),
      ),
      licensesNotAllowed: licensesBad.map((p) => `${p.name}@${p.version}: ${p.license}`),
      auditHighOrCritical: high,
    },
  };
}

// ---- accuracy -------------------------------------------------------------------------------------

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function readExpected(name) {
  const text = readFileSync(path.join(fixtures, `${name}.expected.txt`), 'utf8');
  const field = (key) => {
    const line = text.split('\n').find((l) => l.startsWith(`${key}:`));
    return line ? line.slice(key.length + 1).trim() : '';
  };
  return {
    noText: field('notext') === 'yes',
    required: words(field('required')),
    phrases: field('phrases')
      .split('|')
      .map((p) => words(p))
      .filter((p) => p.length > 0),
    forbidden: words(field('forbidden')),
  };
}

function score(text, expected) {
  const tokens = words(text);
  const set = new Set(tokens);
  const joined = ` ${tokens.join(' ')} `;
  if (expected.noText)
    return {
      score: tokens.length === 0 ? 1 : 0,
      missing: tokens.length === 0 ? [] : ['(text where none belongs)'],
      forbiddenFound: [],
    };
  const missing = [];
  let found = 0;
  for (const w of expected.required) set.has(w) ? found++ : missing.push(w);
  for (const phrase of expected.phrases)
    joined.includes(` ${phrase.join(' ')} `) ? found++ : missing.push(phrase.join(' '));
  const total = expected.required.length + expected.phrases.length;
  const forbiddenFound = expected.forbidden.filter((w) => set.has(w));
  return { score: forbiddenFound.length > 0 ? 0 : found / total, missing, forbiddenFound };
}

// ---- running ---------------------------------------------------------------------------------------

function runOne(candidate, installDir, file) {
  const res = spawnSync(
    process.execPath,
    ['run.mjs', candidate.name, file, path.join(root, 'dist')],
    {
      cwd: installDir,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (res.error || res.status !== 0) {
    return {
      error: res.error ? String(res.error) : `exit ${res.status}: ${res.stderr.slice(0, 500)}`,
      text: '',
      extractMs: 0,
      importMs: 0,
    };
  }
  return JSON.parse(res.stdout);
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const results = {
  label,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  runs,
  candidates: {},
};

for (const candidate of CANDIDATES) {
  console.log(`== ${candidate.name}`);
  const { dir, install } = installCandidate(candidate);
  copyFileSync(path.join(import.meta.dirname, 'run-candidate.mjs'), path.join(dir, 'run.mjs'));
  const extension = candidate.format === 'pdf' ? '.pdf' : '.docx';
  const documents = readdirSync(fixtures)
    .filter((n) => n.endsWith(extension) && existsSync(path.join(fixtures, `${n}.expected.txt`)))
    .sort();
  const perDocument = {};
  for (const name of documents) {
    const file = path.join(fixtures, name);
    const repeat = name === 'long.pdf' ? runs : 1;
    const samples = Array.from({ length: repeat }, () => runOne(candidate, dir, file));
    const first = samples[0];
    const graded = score(first.text, readExpected(name));
    perDocument[name] = {
      score: graded.score,
      missing: graded.missing.slice(0, 12),
      forbiddenFound: graded.forbiddenFound,
      error: first.error ?? null,
      pages: first.pages,
      extractMsMedian: median(samples.map((s) => s.extractMs)),
      importMsMedian: median(samples.map((s) => s.importMs)),
      maxRssKbMedian: median(samples.map((s) => s.maxRssKb ?? 0)),
    };
    console.log(
      `  ${name}: ${(graded.score * 100).toFixed(1)}%${first.error ? ` (error: ${first.error})` : ''}`,
    );
  }
  const scores = Object.values(perDocument).map((d) => d.score);
  const longPdf = perDocument['long.pdf'];
  results.candidates[candidate.name] = {
    format: candidate.format,
    install,
    accuracy: scores.reduce((a, b) => a + b, 0) / scores.length,
    documents: perDocument,
    msPerPage: longPdf?.pages ? longPdf.extractMsMedian / longPdf.pages : null,
    longPdfPeakRssMiB: longPdf ? longPdf.maxRssKbMedian / 1024 : null,
  };
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(results, null, 2)}\n`);
console.log(`wrote ${outFile}`);
