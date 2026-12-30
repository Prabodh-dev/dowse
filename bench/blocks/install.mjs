// Installing the packed tarball with plain npm, with and without ONNXRUNTIME_NODE_INSTALL=skip,
// then the first run: model download, first index, first search.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../lib/machine.mjs';
import { round } from '../lib/stats.mjs';
import { timedCli } from '../lib/run.mjs';

const shell = process.platform === 'win32';

export function folderBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += folderBytes(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

/** Packs the project; returns the path of the tarball. */
export function pack(dir) {
  mkdirSync(dir, { recursive: true });
  const res = spawnSync('pnpm', ['pack', '--pack-destination', dir], {
    cwd: repoRoot,
    shell,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(`pnpm pack failed: ${res.stderr}`);
  const file = readdirSync(dir).find((f) => f.endsWith('.tgz'));
  return { tarball: path.join(dir, file), tarballBytes: statSync(path.join(dir, file)).size };
}

/**
 * One installation: npm install time and size, and, when `modelFrom` is not given, the model
 * download. Then a first run on three small files: index, and the first search (hybrid, the
 * default mode, which loads the model).
 */
export function installAndFirstRun({ work, tarball, skipGpuDownload, modelFrom }) {
  const prefix = mkdtempSync(path.join(work, 'install-'));
  const env = { ...process.env, NO_COLOR: '1' };
  if (skipGpuDownload) env.ONNXRUNTIME_NODE_INSTALL = 'skip';
  else delete env.ONNXRUNTIME_NODE_INSTALL;
  const start = performance.now();
  const res = spawnSync(
    'npm',
    ['install', '--prefix', prefix, '--no-audit', '--no-fund', tarball],
    {
      env,
      shell,
      encoding: 'utf8',
    },
  );
  const installMs = performance.now() - start;
  if (res.status !== 0) throw new Error(`npm install failed: ${res.stderr}`);
  const bin = path.join(prefix, 'node_modules', 'dowse', 'dist', 'cli.js');
  const home = path.join(prefix, 'home');
  const result = {
    skipGpuDownload,
    installMs: round(installMs),
    installedMiB: round(folderBytes(path.join(prefix, 'node_modules')) / 1048576),
  };
  mkdirSync(home, { recursive: true });
  if (modelFrom) {
    cpSync(path.join(modelFrom, 'models'), path.join(home, 'models'), { recursive: true });
  } else {
    const download = timedCli(['model', 'download', '--model', 'minilm', '--yes'], { home, bin });
    if (download.status !== 0) throw new Error(`model download failed: ${download.stderr}`);
    result.modelDownloadMs = round(download.ms);
    result.modelDownloadMiB = Number(
      /Total size:\s+([\d.]+) MiB/.exec(download.stdout)?.[1] ?? NaN,
    );
  }
  const notes = path.join(prefix, 'notes');
  mkdirSync(notes);
  writeFileSync(
    path.join(notes, 'a.txt'),
    'The harbour ferry leaves at nine. The brass kettle is in the cellar.\n',
  );
  writeFileSync(
    path.join(notes, 'b.txt'),
    'Brake pads squeal when I stop. Book the car in at the garage.\n',
  );
  writeFileSync(path.join(notes, 'c.txt'), 'Tomatoes and basil need water in the morning.\n');
  const index = timedCli(['index', notes], { home, bin });
  if (index.status !== 0) throw new Error(`first index failed: ${index.stderr}`);
  const search = timedCli(['search', 'kettle in the cellar'], { home, bin });
  if (search.status !== 0) throw new Error(`first search failed: ${search.stderr}`);
  result.firstIndexMs = round(index.ms);
  result.firstSearchMs = round(search.ms);
  return { ...result, prefix, home };
}

/** Removes an install folder. */
export function removeInstall(dir) {
  rmSync(dir, { recursive: true, force: true });
}
