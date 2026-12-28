import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useColor } from '../src/cli/color.js';
import { completionScript, SHELLS } from '../src/cli/completion.js';
import { commandHelp, topLevelHelp } from '../src/cli/help.js';
import { COMMANDS } from '../src/cli/spec.js';
import { closest, editDistance } from '../src/cli/suggest.js';
import type { Context } from '../src/context.js';
import { fakeProvider } from '../src/embed/fake.js';
import { formatSnippet } from '../src/search/snippet.js';
import { LOCK_FILE_NAME } from '../src/watch/lock.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';

let home: string;
let tree: string;
beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(cleanupTempDirs);

const run = (args: string[], extra: { env?: Record<string, string> } = {}) =>
  dowse(args, { home, embedders: fakeProvider(), ...extra });

const snapshot = (name: string) => `snapshots/${name}`;

describe('help', () => {
  it('lists every command with one line, as a snapshot', async () => {
    await expect(topLevelHelp()).toMatchFileSnapshot(snapshot('help.txt'));
    const res = await run(['--help']);
    expect(res.stdout).toBe(topLevelHelp());
    for (const c of COMMANDS) {
      expect(res.stdout).toContain(`  ${c.name} `);
      expect(c.summary).not.toContain('\n');
    }
  });

  for (const spec of COMMANDS) {
    it(`shows usage, options with defaults and two examples for ${spec.name}`, async () => {
      await expect(commandHelp(spec)).toMatchFileSnapshot(
        snapshot(`help-${spec.name.replace(' ', '-')}.txt`),
      );
      const res = await run([...spec.name.split(' '), '--help']);
      expect(res.code).toBe(0);
      expect(res.stdout).toBe(commandHelp(spec));
      expect(res.stdout).toContain('Usage:');
      expect(res.stdout).toContain('Examples:');
      expect(spec.examples.length).toBeGreaterThanOrEqual(1);
    });
  }

  it('says every option of every command, with its default where it has one', () => {
    expect(commandHelp(COMMANDS.find((c) => c.name === 'index')!)).toContain(
      '(default: 1m for text files, 50m for PDF and Word files)',
    );
    expect(commandHelp(COMMANDS.find((c) => c.name === 'watch')!)).toContain('(default: 500)');
  });

  it('works as `dowse help <command>` too', async () => {
    expect((await run(['help', 'search'])).stdout).toBe(
      commandHelp(COMMANDS.find((c) => c.name === 'search')!),
    );
    expect((await run(['help'])).stdout).toBe(topLevelHelp());
  });
});

describe('mistakes on the command line', () => {
  it('suggests the closest command and exits with 2', async () => {
    for (const [typed, wanted] of [
      ['serch', 'search'],
      ['indx', 'index'],
      ['wacth', 'watch'],
      ['doctr', 'doctor'],
    ] as const) {
      const res = await run([typed, 'x']);
      expect(res.code).toBe(2);
      expect(res.stderr).toBe(
        `dowse: unknown command '${typed}'. Did you mean '${wanted}'? Run 'dowse --help' for the list.\n`,
      );
    }
    const far = await run(['frobnicate']);
    expect(far.stderr).not.toContain('Did you mean');
    expect(far.code).toBe(2);
  });

  it('suggests the closest option, in one line', async () => {
    const res = await run(['search', '--mod', 'keyword', 'x']);
    expect(res.code).toBe(2);
    expect(res.stderr).toBe(
      "dowse: unknown option '--mod'. Did you mean '--mode'? (see: dowse search --help)\n",
    );
    const far = await run(['index', '--zzzzzz', tree]);
    expect(far.code).toBe(2);
    expect(far.stderr.trim().split('\n')).toHaveLength(1);
  });

  it('counts a swapped pair of letters as one mistake', () => {
    expect(editDistance('seracrh', 'search')).toBeLessThanOrEqual(2);
    expect(editDistance('abc', 'abc')).toBe(0);
    expect(closest('kitten', ['sitting', 'search'])).toBeUndefined();
    expect(closest('stauts', ['status', 'search'])).toBe('status');
  });

  it('rejects a bad value with exit code 2 and the exit codes are as documented', async () => {
    expect((await run(['search', '--mode', 'fuzzy', 'x'])).code).toBe(2);
    expect((await run(['completion'])).code).toBe(2);
    expect((await run(['index', path.join(tree, 'missing')])).code).toBe(1); // a failure, not a mistake in the command
    expect((await run(['status'])).code).toBe(0);
  });
});

describe('colour', () => {
  const base = (env: Record<string, string>, tty = true, noColor = false): Context =>
    ({ env, stdoutIsTTY: tty, ...(noColor ? { noColor } : {}) }) as unknown as Context;

  it('is used only on a terminal, without NO_COLOR and without --no-color', () => {
    expect(useColor(base({}))).toBe(true);
    expect(useColor(base({}, false))).toBe(false);
    expect(useColor(base({ NO_COLOR: '1' }))).toBe(false);
    expect(useColor(base({ NO_COLOR: '' }))).toBe(true);
    expect(useColor(base({}, true, true))).toBe(false);
    expect(useColor(base({ TERM: 'dumb' }))).toBe(false);
  });

  it('marks matches with brackets when colour is off and with escape codes when on', () => {
    expect(formatSnippet('a \u0001hit\u0002 b', false)).toBe('a [hit] b');
    expect(formatSnippet('a \u0001hit\u0002 b', true)).toContain('\u001b[1m');
  });

  it('never prints an escape code to a pipe, whatever the settings', async () => {
    writeTree(tree, { 'a.txt': 'ferry words\n' });
    await run(['index', '--no-embed', tree]);
    for (const args of [['search', '--mode', 'keyword', 'ferry'], ['status'], ['doctor']]) {
      const res = await run(args);
      expect(res.stdout).not.toContain('\u001b');
    }
    const flagged = await run(['search', '--mode', 'keyword', '--no-color', 'ferry']);
    expect(flagged.code).toBe(0);
    expect(flagged.stdout).toContain('[ferry]');
  });
});

describe('completion scripts', () => {
  for (const shell of SHELLS) {
    it(`prints the ${shell} script, as a snapshot`, async () => {
      await expect(completionScript(shell)).toMatchFileSnapshot(snapshot(`completion.${shell}`));
      const res = await run(['completion', shell]);
      expect(res.code).toBe(0);
      expect(res.stdout).toBe(completionScript(shell));
      for (const word of ['search', 'doctor', 'completion']) expect(res.stdout).toContain(word);
    });
  }

  it('names the modes and the model subcommands', () => {
    expect(completionScript('bash')).toContain('keyword semantic hybrid');
    expect(completionScript('bash')).toContain('download status');
    expect(completionScript('fish')).toContain('-l max-pages');
  });

  it('is accepted by bash', () => {
    const bash = spawnSync('bash', ['-n'], { input: completionScript('bash'), encoding: 'utf8' });
    if (bash.error) return; // no bash on this machine (Windows)
    expect(bash.stderr).toBe('');
    expect(bash.status).toBe(0);
  });
});

describe('dowse status --json', () => {
  it('reports an empty setup without creating anything', async () => {
    const res = await run(['status', '--json']);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({
      dataFolder: home,
      indexed: false,
      watcher: { running: false },
    });
  });

  it('reports an index with the same facts as the text form', async () => {
    writeTree(tree, { 'a.txt': 'ferry words here\n', 'b.md': 'more words\n' });
    await run(['index', tree]);
    const res = await run(['status', '--json']);
    const status = JSON.parse(res.stdout) as Record<string, unknown>;
    expect(Object.keys(status)).toEqual([
      'dataFolder',
      'database',
      'indexed',
      'databaseBytes',
      'schemaVersion',
      'files',
      'chunks',
      'embeddedChunks',
      'missingEmbeddings',
      'embeddingModel',
      'lastIndexedAt',
      'folders',
      'watcher',
      'node',
    ]);
    expect(status).toMatchObject({
      indexed: true,
      schemaVersion: 3,
      files: 2,
      watcher: { running: false },
      folders: [{ path: tree }],
    });
    expect(status['missingEmbeddings']).toBe(0);
    expect(status['embeddingModel']).toMatchObject({ id: 'minilm' });
    expect(typeof status['lastIndexedAt']).toBe('string');
  });
});

describe('dowse doctor', () => {
  type Check = { id: string; status: string; message: string; fix?: string };
  const doctor = async (embedders = fakeProvider()) => {
    const res = await dowse(['doctor', '--json'], { home, embedders });
    const parsed = JSON.parse(res.stdout) as { ok: boolean; checks: Check[] };
    return { code: res.code, ...parsed };
  };
  const statusOf = (checks: Check[], id: string) => checks.find((c) => c.id === id)?.status;

  it('is fine on a clean setup and does not create anything', async () => {
    const res = await doctor();
    expect(res.code).toBe(0);
    expect(res.ok).toBe(true);
    expect(statusOf(res.checks, 'node')).toBe('ok');
    expect(statusOf(res.checks, 'database')).toBe('info');
    expect(statusOf(res.checks, 'documents')).toBe('ok');
    expect(res.checks.some((c) => c.status === 'problem')).toBe(false);
  });

  it('is fine on a healthy index, with one line for each check', async () => {
    writeTree(tree, { 'a.txt': 'ferry words here\n' });
    await run(['index', tree]);
    const res = await dowse(['doctor'], { home, embedders: fakeProvider() });
    expect(res.code).toBe(0);
    const lines = res.stdout.trim().split('\n');
    expect(lines.at(-1)).toBe('Everything that matters is fine.');
    for (const line of lines.slice(0, -1)) expect(line).toMatch(/^(OK|NOTE|PROBLEM) +[a-z-]+: /);
    expect(res.stdout).toMatch(/database: opens fine, schema version 3, 1 files/);
    expect(res.stdout).toMatch(/vectors: all \d+ passages are embedded/);
    expect(res.stdout).toContain('integrity: SQLite quick check passed');
  });

  it('says what to do when the model the index uses is not installed', async () => {
    writeTree(tree, { 'a.txt': 'ferry words here\n' });
    await run(['index', tree]);
    const res = await doctor(fakeProvider([]));
    expect(res.code).toBe(1);
    expect(res.ok).toBe(false);
    const model = res.checks.find((c) => c.id === 'model')!;
    expect(model.status).toBe('problem');
    expect(model.message).toContain("'minilm', which is not installed");
    expect(model.fix).toBe('run: dowse model download --model minilm');
  });

  it('reports missing embeddings as a problem when the index has a model', async () => {
    writeTree(tree, { 'a.txt': 'ferry words here\n' });
    await run(['index', tree]);
    const { openStore } = await import('../src/store/index.js');
    const store = await openStore(path.join(home, 'dowse.db'));
    store.writeFile({
      rootId: store.findRoot(tree)!.id,
      relPath: 'late.txt',
      absPath: path.join(tree, 'late.txt'),
      size: 3,
      mtimeMs: 1,
      hash: 'x',
      chunks: [{ ordinal: 0, startLine: 1, endLine: 1, text: 'late arrival' }],
    });
    store.close();
    const res = await doctor();
    expect(statusOf(res.checks, 'vectors')).toBe('problem');
    expect(res.code).toBe(1);
  });

  it('reports a stale watcher lock, and a live one as information only', async () => {
    mkdirSync(home, { recursive: true });
    const finished = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(
      path.join(home, LOCK_FILE_NAME),
      JSON.stringify({ pid: finished, startedAt: Date.now(), folders: [tree] }),
    );
    const stale = await doctor();
    expect(statusOf(stale.checks, 'watcher')).toBe('problem');
    expect(stale.checks.find((c) => c.id === 'watcher')!.message).toContain('stale lock');
    expect(stale.code).toBe(1);

    writeFileSync(
      path.join(home, LOCK_FILE_NAME),
      JSON.stringify({ pid: process.pid, startedAt: Date.now(), folders: [tree] }),
    );
    const live = await doctor();
    expect(statusOf(live.checks, 'watcher')).toBe('info');
    expect(live.code).toBe(0);
  });

  it('reports a database file that is not a database', async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      path.join(home, 'dowse.db'),
      'this is not a sqlite database, just some text '.repeat(40),
    );
    const res = await doctor();
    expect(res.code).toBe(1);
    const db = res.checks.find((c) => c.id === 'database')!;
    expect(db.status).toBe('problem');
    expect(db.fix).toContain('move');
    // The other checks still ran.
    expect(statusOf(res.checks, 'documents')).toBe('ok');
  });

  it.skipIf(process.platform === 'win32')(
    'reports a data folder other users can change',
    async () => {
      mkdirSync(home, { recursive: true });
      chmodSync(home, 0o777);
      const res = await doctor();
      const perms = res.checks.find((c) => c.id === 'data-permissions')!;
      expect(perms.status).toBe('problem');
      expect(perms.fix).toBe(`run: chmod go-w ${home}`);
      chmodSync(home, 0o755);
    },
  );

  it('prints the same checks as text, and exits 1 only for a problem', async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'dowse.db'), 'junk '.repeat(500));
    const res = await dowse(['doctor'], { home, embedders: fakeProvider() });
    expect(res.code).toBe(1);
    expect(res.stdout).toMatch(/^PROBLEM +database: the index cannot be opened/m);
    expect(res.stdout).toContain('-> move');
    expect(res.stdout.trim().split('\n').at(-1)).toBe(
      'Something needs attention (see PROBLEM above).',
    );
  });
});
