// Runs the retrieval evaluation once for every chunk setting in eval/variants.json, and the token
// statistics of the corpus and of this repository's src/ and tests/ for the same settings.
//
//   node eval/run-variants.mjs <corpus-folder> <output-folder> [label,label,...]
//
// Writes <output-folder>/<label>.eval.json and <label>.tokens.json. Needs the same things as
// eval/run.mjs, and `pnpm build`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [corpus, outFolder, only] = process.argv.slice(2);
if (!corpus || !outFolder) {
  console.error('usage: node eval/run-variants.mjs <corpus-folder> <output-folder> [labels]');
  process.exit(2);
}
const home = process.env.DOWSE_HOME;
if (!home) throw new Error('set DOWSE_HOME to the folder that holds the downloaded models');
const root = path.resolve(import.meta.dirname, '..');
const variants = JSON.parse(readFileSync(path.join(import.meta.dirname, 'variants.json'), 'utf8'));
const wanted = only ? only.split(',') : variants.map((v) => v.label);
mkdirSync(outFolder, { recursive: true });

for (const variant of variants.filter((v) => wanted.includes(v.label))) {
  console.error(`== ${variant.label} (${variant.chunk})`);
  const tokens = spawnSync(
    process.execPath,
    [
      path.join(import.meta.dirname, 'token-stats.mjs'),
      path.join(home, 'models', 'minilm', 'q8'),
      corpus,
      path.join(root, 'src'),
      path.join(root, 'tests'),
    ],
    { env: { ...process.env, DOWSE_CHUNK: variant.chunk }, encoding: 'utf8' },
  );
  if (tokens.status !== 0)
    throw new Error(`token-stats failed for ${variant.label}:\n${tokens.stderr}`);
  writeFileSync(path.join(outFolder, `${variant.label}.tokens.json`), tokens.stdout);
  const run = spawnSync(
    process.execPath,
    [
      path.join(import.meta.dirname, 'run.mjs'),
      corpus,
      path.join(outFolder, `${variant.label}.eval.json`),
      '--chunk',
      variant.chunk,
      '--label',
      variant.label,
    ],
    { stdio: 'inherit' },
  );
  if (run.status !== 0) throw new Error(`run.mjs failed for ${variant.label}`);
}
