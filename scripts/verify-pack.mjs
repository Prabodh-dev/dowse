// Packs the project, installs the tarball into a throwaway prefix with npm,
// runs the installed `dowse --version` and checks it matches package.json.
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'dowse-pack-'));

function sh(command, cwd) {
  return execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

try {
  const packDir = join(work, 'pack');
  const prefix = join(work, 'prefix');
  sh(`pnpm pack --pack-destination "${packDir}"`, root);
  const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new Error(`expected one tarball, found ${tarballs.length}`);
  const tarball = join(packDir, tarballs[0]);

  sh(`npm install --prefix "${prefix}" --no-audit --no-fund "${tarball}"`, work);

  const binName = process.platform === 'win32' ? 'dowse.cmd' : 'dowse';
  const bin = join(prefix, 'node_modules', '.bin', binName);
  const out = sh(`"${bin}" --version`, work).trim();
  if (out !== pkg.version) {
    throw new Error(`installed dowse printed '${out}', package.json says '${pkg.version}'`);
  }
  console.log(`ok: installed dowse --version printed ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
