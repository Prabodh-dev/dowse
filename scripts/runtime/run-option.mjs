// Measures one runtime option in a throwaway folder: a plain `npm install` of its dependencies
// (wall time, size, what ran, what was downloaded, from where), then the real model on a fixed set
// of real chunks with one thread and with the worker pool.
//
//   node scripts/runtime/run-option.mjs <option> <work-folder> <DOWSE_HOME> <chunks.jsonl> <out-folder>
//        [--models minilm,bge-small] [--no-bench]
//
// <option> is transformers, onnxruntime-node or onnxruntime-web. Two pure
// modules are copied from scripts/runtime/lib. The results go to <out-folder>/<option>/. The installed
// folder is left in place so offline-check.mjs can use it; the caller removes <work-folder>.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpus, platform, arch, release } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [option, workFolder, home, chunks, outFolder] = positional;
const flag = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : (process.argv[i + 1] ?? '');
};
if (!outFolder) {
  console.error('usage: see the top of run-option.mjs');
  process.exit(2);
}
const models = (flag('models') ?? 'minilm,bge-small').split(',');
const noBench = process.argv.includes('--no-bench');

const DEPENDENCIES = {
  transformers: { '@huggingface/transformers': '4.3.2' },
  'onnxruntime-node': { 'onnxruntime-node': '1.31.1', '@huggingface/tokenizers': '0.2.0' },
  'onnxruntime-web': { 'onnxruntime-web': '1.31.1', '@huggingface/tokenizers': '0.2.0' },
};
if (!DEPENDENCIES[option]) throw new Error(`unknown option '${option}'`);

const dir = path.resolve(workFolder, option);
const out = path.resolve(outFolder, option);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
mkdirSync(out, { recursive: true });
writeFileSync(
  path.join(dir, 'package.json'),
  JSON.stringify(
    {
      name: `runtime-${option}`,
      private: true,
      type: 'module',
      dependencies: DEPENDENCIES[option],
    },
    null,
    2,
  ),
);

function walkFiles(folder, visit) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) walkFiles(full, visit);
    else if (entry.isFile()) visit(full, statSync(full).size);
  }
}

// ---- install
const preload = path.join(root, 'scripts', 'runtime', 'trace-hosts.cjs').replaceAll('\\', '/');
const hostsFile = path.join(out, 'install-hosts.txt');
rmSync(hostsFile, { force: true });
const started = performance.now();
const install = spawnSync(
  'npm',
  ['install', '--no-audit', '--no-fund', '--foreground-scripts', '--loglevel=notice'],
  {
    cwd: dir,
    shell: process.platform === 'win32',
    encoding: 'utf8',
    env: {
      ...process.env,
      DOWSE_TRACE_HOSTS: hostsFile,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require=${preload}`.trim(),
    },
  },
);
const installSeconds = Number(((performance.now() - started) / 1000).toFixed(1));
writeFileSync(path.join(out, 'install.log'), `${install.stdout}\n${install.stderr}`);
if (install.status !== 0) throw new Error(`npm install failed:\n${install.stderr}`);

const modules = path.join(dir, 'node_modules');
let totalBytes = 0;
const addons = [];
const gpuFiles = [];
const biggest = [];
const installScripts = [];
walkFiles(modules, (file, size) => {
  totalBytes += size;
  const rel = path.relative(modules, file).split(path.sep).join('/');
  if (file.endsWith('.node')) addons.push(rel);
  if (/cuda|tensorrt|directml|dxcompiler|providers_/i.test(path.basename(file)))
    gpuFiles.push({ file: rel, mib: Number((size / 1048576).toFixed(1)) });
  biggest.push({ file: rel, mib: Number((size / 1048576).toFixed(1)) });
  if (path.basename(file) === 'package.json') {
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      for (const name of ['preinstall', 'install', 'postinstall']) {
        if (pkg.scripts?.[name])
          installScripts.push({
            package: `${pkg.name}@${pkg.version}`,
            script: name,
            command: pkg.scripts[name],
          });
      }
    } catch {
      /* not a package manifest */
    }
  }
});
biggest.sort((a, b) => b.mib - a.mib);
const hosts = existsSync(hostsFile)
  ? Object.entries(
      readFileSync(hostsFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .reduce((acc, h) => ({ ...acc, [h]: (acc[h] ?? 0) + 1 }), {}),
    )
  : [];
const installReport = {
  seconds: installSeconds,
  nodeModulesMiB: Number((totalBytes / 1048576).toFixed(1)),
  packages: readdirSync(modules).length,
  hostsRequested: Object.fromEntries(hosts),
  installScripts,
  nativeAddons: addons,
  gpuFiles,
  sharpPresent: existsSync(path.join(modules, 'sharp')) || existsSync(path.join(modules, '@img')),
  largestFiles: biggest.slice(0, 8),
};
console.error(
  `${option}: installed in ${installSeconds}s, ${installReport.nodeModulesMiB} MiB, hosts ${JSON.stringify(installReport.hostsRequested)}`,
);

// ---- benchmark
const bench = [];
if (!noBench) {
  const benchDir = path.join(dir, 'bench');
  mkdirSync(path.join(benchDir, 'lib'), { recursive: true });
  for (const file of ['embedder.mjs', 'worker.mjs', 'bench.mjs']) {
    cpSync(path.join(root, 'scripts', 'runtime', file), path.join(benchDir, file));
  }
  for (const file of ['tokenize.mjs', 'pooling.mjs']) {
    cpSync(path.join(root, 'scripts', 'runtime', 'lib', file), path.join(benchDir, 'lib', file));
  }
  for (const model of models) {
    for (const phase of ['single', 'pool']) {
      const resultFile = path.join(out, `${model}-${phase}.json`);
      const run = spawnSync(
        process.execPath,
        [
          path.join(benchDir, 'bench.mjs'),
          '--option',
          option,
          '--model',
          model,
          '--phase',
          phase,
          '--home',
          path.resolve(home),
          '--chunks',
          path.resolve(chunks),
          '--out',
          resultFile,
        ],
        { cwd: benchDir, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'] },
      );
      if (run.status !== 0) throw new Error(`${option} ${model} ${phase} failed`);
      bench.push(JSON.parse(readFileSync(resultFile, 'utf8')));
    }
  }
}

writeFileSync(
  path.join(out, 'result.json'),
  `${JSON.stringify(
    {
      option,
      machine: {
        platform: platform(),
        arch: arch(),
        release: release(),
        cpu: cpus()[0]?.model,
        logicalCores: cpus().length,
      },
      node: process.version,
      install: installReport,
      bench,
    },
    null,
    2,
  )}\n`,
);
