// End-to-end check with the REAL model, for the "Model" workflow. Run after `pnpm build`:
//
//   node scripts/model-e2e.mjs
//
// 1. downloads the default model (the only step that uses the network),
// 2. indexes a small folder and searches it by keyword and by meaning,
// 3. repeats indexing and searching with every network call blocked (scripts/block-network.cjs,
//    plus unroutable proxy and Hugging Face endpoint variables) to show that nothing after the
//    download needs the network.
// DOWSE_HOME must point at an empty temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cli = path.join(root, 'dist', 'cli.js');
const home = process.env.DOWSE_HOME;
if (!home) throw new Error('set DOWSE_HOME to an empty temporary folder');
const notes = mkdtempSync(path.join(tmpdir(), 'dowse-notes-'));

function fail(message) {
  throw new Error(`model-e2e: ${message}`);
}

function dowse(args, { offline = false } = {}) {
  const env = { ...process.env, DOWSE_HOME: home };
  if (offline) {
    const preload = path.join(root, 'scripts', 'block-network.cjs').replaceAll('\\', '/');
    // --disable-warning=UNDICI-EHPA hides only the "EnvHttpProxyAgent is experimental" notice that
    // NODE_USE_ENV_PROXY causes on every command. Every other warning and error still prints.
    env.NODE_OPTIONS =
      `${process.env.NODE_OPTIONS ?? ''} --require=${preload} --disable-warning=UNDICI-EHPA`.trim();
    // A second, independent barrier: nothing may be reachable through these either.
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy']) {
      env[name] = 'http://127.0.0.1:9';
    }
    env.HF_ENDPOINT = 'http://127.0.0.1:9';
    env.NODE_USE_ENV_PROXY = '1';
  }
  const res = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  console.log(
    `$ dowse ${args.join(' ')}${offline ? '   (network blocked)' : ''}\n${res.stdout}${res.stderr}`,
  );
  return res;
}

function expect(res, code, pattern, label) {
  if (res.status !== code) fail(`${label}: exit ${res.status}, expected ${code}`);
  if (pattern && !pattern.test(res.stdout)) fail(`${label}: output does not match ${pattern}`);
}

try {
  writeFileSync(
    path.join(notes, 'car.md'),
    '# Car\n\nThe brake pads squeal when I stop. I should book the vehicle in at the garage for new rotors.\n',
  );
  writeFileSync(
    path.join(notes, 'garden.md'),
    '# Garden\n\nThe tomatoes need watering every morning and the basil wants partial shade.\n',
  );
  writeFileSync(
    path.join(notes, 'budget.md'),
    '# Budget\n\nQuarterly spending review: compare invoices against the forecast.\n',
  );
  writeFileSync(
    path.join(notes, 'recipe.md'),
    '# Recipe\n\nSimmer the lentils with cumin and garlic, then stir in lemon juice.\n',
  );

  // Proof that the block works, before relying on it.
  const probe = spawnSync(
    process.execPath,
    [
      '--require',
      path.join(root, 'scripts', 'block-network.cjs'),
      '-e',
      "fetch('https://huggingface.co').then(() => process.exit(0), () => process.exit(7))",
    ],
    { encoding: 'utf8' },
  );
  if (probe.status !== 7) fail('the network block did not stop a fetch');

  expect(dowse(['model', 'download', '--yes']), 0, /Installed 'minilm'/, 'download');
  expect(dowse(['model', 'status']), 0, /minilm .*: installed/, 'model status');

  // Offline from here on.
  expect(dowse(['index', notes], { offline: true }), 0, /embedded 4 chunks/, 'index');
  expect(
    dowse(['search', '--mode', 'keyword', 'automobile', '--limit', '3'], { offline: true }),
    0,
    /No results/,
    'keyword search finds nothing',
  );
  // The default mode is hybrid when a model is installed and the chunks have vectors. The semantic
  // half finds the car note for the word that no note contains.
  const plain = dowse(['search', 'automobile', '--limit', '3'], { offline: true });
  expect(
    plain,
    0,
    /^Hybrid search \(keyword and meaning, model minilm/,
    'default search is hybrid',
  );
  if (!/^1\. car\.md:/m.test(plain.stdout))
    fail('the default (hybrid) search did not put car.md first');
  const semantic = dowse(
    [
      'search',
      '--mode',
      'semantic',
      '--json',
      '--limit',
      '1',
      'my automobile makes a noise when slowing down',
    ],
    { offline: true },
  );
  expect(semantic, 0, null, 'semantic search');
  const hits = JSON.parse(semantic.stdout);
  if (hits[0]?.path !== 'car.md')
    fail(`semantic search put ${hits[0]?.path} first, expected car.md`);
  const food = dowse(
    ['search', '--mode', 'semantic', '--json', '--limit', '1', 'something to cook with legumes'],
    { offline: true },
  );
  if (JSON.parse(food.stdout)[0]?.path !== 'recipe.md')
    fail('the legume query did not find recipe.md');

  writeFileSync(
    path.join(notes, 'budget.md'),
    '# Budget\n\nQuarterly spending review: compare invoices against the forecast.\nAlso check the travel claims.\n',
  );
  expect(dowse(['index', notes], { offline: true }), 0, /unchanged 3/, 're-index');
  expect(dowse(['status'], { offline: true }), 0, /Missing embeddings:\s+0/, 'status');
  console.log('model-e2e: all checks passed');
} finally {
  rmSync(notes, { recursive: true, force: true });
}
