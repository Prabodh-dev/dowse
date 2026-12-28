import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LineChunker } from '../src/chunk/lines.js';
import { DEFAULT_MAX_FILE_SIZE, indexRoot } from '../src/indexer.js';
import { SqliteStore } from '../src/store/sqlite.js';
import { FakeEmbedder, fakeProvider } from '../src/embed/fake.js';
import type { Embedder, EmbedderProvider } from '../src/embed/types.js';
import { EMBED_BATCH, embedMissing } from '../src/embedding.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';

let home: string;
let tree: string;

beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(cleanupTempDirs);

interface Extra {
  embedders?: EmbedderProvider;
  signal?: AbortSignal;
}
const run = (args: string[], extra: Extra = {}) =>
  dowse(args, { home, embedders: fakeProvider(), ...extra });

function sample(): void {
  writeTree(tree, {
    'garden.md': 'tomatoes basil watering morning garden\n',
    'car.md': 'brake pads squeal garage rotors\n',
    'budget.md': 'quarterly spending review invoices forecast\n',
  });
}

describe('indexing with embeddings', () => {
  it('embeds every chunk and reports it', async () => {
    sample();
    const res = await run(['index', tree]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Embedding 3 chunks with minilm');
    expect(res.stdout).toMatch(/embedded 3 chunks in/);
    const status = await run(['status']);
    expect(status.stdout).toMatch(/Embedding model:\s+minilm \(fake, 16 dimensions\)/);
    expect(status.stdout).toMatch(/Embedded chunks:\s+3 of 3/);
    expect(status.stdout).toMatch(/Missing embeddings:\s+0/);
  });

  it('--no-embed leaves the chunks without vectors and keyword search works', async () => {
    sample();
    const res = await run(['index', '--no-embed', tree]);
    expect(res.stdout).not.toContain('Embedding');
    const status = await run(['status']);
    expect(status.stdout).toMatch(/Embedded chunks:\s+0 of 3/);
    expect(status.stdout).toMatch(/Missing embeddings:\s+3/);
    expect((await run(['search', 'garage'])).stdout).toContain('car.md');
  });

  it('says so, and keeps working, when no model is installed', async () => {
    sample();
    const res = await run(['index', tree], { embedders: fakeProvider([]) });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('dowse model download');
    expect((await run(['search', 'garage'])).stdout).toContain('car.md');
  });

  it('a second run embeds nothing new, an edit re-embeds only that file', async () => {
    sample();
    await run(['index', tree]);
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('unchanged 3');
    expect(again.stdout).toContain('All 3 chunks already have embeddings');

    writeFileSync(path.join(tree, 'car.md'), 'completely different words about oranges\n');
    const edited = await run(['index', tree]);
    expect(edited.stdout).toContain('updated 1');
    expect(edited.stdout).toContain('Embedding 1 chunks');
    expect((await run(['status'])).stdout).toMatch(/Embedded chunks:\s+3 of 3/);
  });

  it('removes the vectors of a deleted file and of a forgotten folder', async () => {
    sample();
    await run(['index', tree]);
    rmSync(path.join(tree, 'budget.md'));
    await run(['index', tree]);
    expect((await run(['status'])).stdout).toMatch(/Embedded chunks:\s+2 of 2/);
    await run(['forget', tree]);
    expect((await run(['status'])).stdout).toMatch(/Embedded chunks:\s+0 of 0/);
  });

  it('backfills exactly the missing chunks after an interrupted run', async () => {
    // More chunks than one group, so the run can stop between groups.
    const files: Record<string, string> = {};
    const total = EMBED_BATCH * 2 + 10;
    for (let i = 0; i < total; i++) files[`f${i}.txt`] = `unique${i} words here`;
    writeTree(tree, files);

    const controller = new AbortController();
    const inner = fakeProvider();
    const stopping: EmbedderProvider = {
      isInstalled: (key) => inner.isInstalled(key),
      open: async (key, options) => {
        const real = await inner.open(key, options);
        // Ask for a stop right after the first group has been embedded.
        const wrapped: Embedder = {
          modelId: real.modelId,
          dtype: real.dtype,
          dimension: real.dimension,
          embed: async (texts, kind) => {
            const out = await real.embed(texts, kind);
            controller.abort();
            return out;
          },
          close: () => real.close(),
        };
        return wrapped;
      },
    };
    const first = await run(['index', tree], { embedders: stopping, signal: controller.signal });
    expect(first.code).toBe(130);
    expect(first.stdout).toContain(`Interrupted after ${EMBED_BATCH} of ${total}`);
    const partial = await run(['status']);
    expect(partial.stdout).toMatch(new RegExp(`Embedded chunks:\\s+${EMBED_BATCH} of ${total}`));

    // Nothing is half written, and the next run does exactly the rest.
    const second = await run(['index', tree]);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain(`Embedding ${total - EMBED_BATCH} chunks`);
    expect((await run(['status'])).stdout).toMatch(
      new RegExp(`Embedded chunks:\\s+${total} of ${total}`),
    );
  });

  it('closes the embedder when indexing succeeds', async () => {
    sample();
    const provider = fakeProvider();
    await run(['index', tree], { embedders: provider });
    expect(provider.opened).toHaveLength(1);
    expect(provider.opened[0]!.closed).toBe(true);
  });

  it('closes the embedder when embedding fails', async () => {
    sample();
    const broken = new FakeEmbedder('minilm');
    broken.embed = () => Promise.reject(new Error('boom'));
    const provider: EmbedderProvider = {
      isInstalled: () => true,
      open: () => Promise.resolve(broken),
    };
    const res = await run(['index', tree], { embedders: provider });
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('boom');
    expect(broken.closed).toBe(true);
  });

  it('rejects conflicting or unknown model options', async () => {
    sample();
    expect((await run(['index', '--no-embed', '--model', 'minilm', tree])).code).toBe(2);
    expect((await run(['index', '--model', 'nope', tree])).code).toBe(2);
    const missing = await run(['index', '--model', 'bge-small', tree], {
      embedders: fakeProvider(['minilm']),
    });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('dowse model download --model bge-small');
  });
});

describe('changed chunk settings', () => {
  it('reads every file again, and re-embeds, when the chunker changes', async () => {
    sample();
    await run(['index', tree]);
    const quiet = await run(['index', tree]);
    expect(quiet.stdout).not.toContain('chunk settings changed');
    // Pretend the files were chunked by an older version.
    const store = new SqliteStore(path.join(home, 'dowse.db'));
    store.setMeta('chunker', 'lines:150-200-25-2400');
    store.close();
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('the chunk settings changed, so every file was read again');
    expect(again.stdout).toContain('updated 3');
    expect(again.stdout).toContain('Embedding 3 chunks');
    const next = await run(['index', tree]);
    expect(next.stdout).toContain('unchanged 3');
  });
});

describe('an index made with the previous chunk settings', () => {
  // The settings dowse used before this one: 30 to 50 words, at most 600 characters.
  const previous = new LineChunker({
    minWords: 30,
    maxWords: 50,
    overlapWords: 10,
    maxChars: 600,
  });

  /** Ten files of about 400 words each, so old and new settings give different chunk counts. */
  function writeLongFiles(): void {
    const files: Record<string, string> = {};
    for (let f = 0; f < 10; f++) {
      files[`doc${f}.md`] = Array.from(
        { length: 40 },
        (_, line) => `file${f} line${line} alpha beta gamma delta epsilon zeta eta theta iota`,
      ).join('\n');
    }
    writeTree(tree, files);
  }

  async function indexWithPrevious(): Promise<number> {
    const store = new SqliteStore(path.join(home, 'dowse.db'));
    await indexRoot(store, tree, { maxFileSize: DEFAULT_MAX_FILE_SIZE, chunker: previous });
    const embedder = new FakeEmbedder('minilm');
    store.useIndexModel({ modelId: 'minilm', dtype: embedder.dtype, dim: embedder.dimension });
    await embedMissing(store, embedder);
    const chunks = store.stats().chunks;
    store.close();
    return chunks;
  }

  it('is cut again and embedded again on the next index, with a clear message', async () => {
    writeLongFiles();
    const before = await indexWithPrevious();
    const expected = new LineChunker().chunk(
      Array.from(
        { length: 40 },
        (_, line) => `file0 line${line} alpha beta gamma delta epsilon zeta eta theta iota`,
      ).join('\n'),
    ).length;
    expect(expected * 10).not.toBe(before);

    const res = await run(['index', tree]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('the chunk settings changed, so every file was read again');
    expect(res.stdout).toContain('its passages are cut anew, so their embeddings are made again');
    expect(res.stdout).toContain('updated 10');
    expect(res.stdout).toContain(`Embedding ${expected * 10} chunks with minilm`);
    const status = await run(['status']);
    expect(status.stdout).toMatch(
      new RegExp(`Embedded chunks:\\s+${expected * 10} of ${expected * 10}`),
    );
    expect(status.stdout).toMatch(/Missing embeddings:\s+0/);
    expect((await run(['search', 'file3'])).stdout).toContain('doc3.md');
    // The files were not read a third time.
    expect((await run(['index', tree])).stdout).toContain('unchanged 10');
  });

  it('can be stopped in the middle of the re-embedding and then finishes exactly the rest', async () => {
    writeLongFiles();
    await indexWithPrevious();
    const controller = new AbortController();
    const inner = fakeProvider();
    const stopping: EmbedderProvider = {
      isInstalled: (key) => inner.isInstalled(key),
      open: async (key, options) => {
        const real = await inner.open(key, options);
        return {
          modelId: real.modelId,
          dtype: real.dtype,
          dimension: real.dimension,
          embed: async (texts, kind) => {
            const out = await real.embed(texts, kind);
            controller.abort();
            return out;
          },
          close: () => real.close(),
        };
      },
    };
    const first = await run(['index', tree], { embedders: stopping, signal: controller.signal });
    expect(first.code).toBe(130);
    expect(first.stdout).toContain('the chunk settings changed');
    const partial = (await run(['status'])).stdout;
    const total = Number(/Embedded chunks:\s+\d+ of (\d+)/.exec(partial)?.[1]);
    expect(partial).toMatch(new RegExp(`Embedded chunks:\\s+${EMBED_BATCH} of ${total}`));

    const second = await run(['index', tree]);
    expect(second.code).toBe(0);
    // The files are not read again, only the missing embeddings are made.
    expect(second.stdout).not.toContain('chunk settings changed');
    expect(second.stdout).toContain(`Embedding ${total - EMBED_BATCH} chunks`);
    expect((await run(['status'])).stdout).toMatch(
      new RegExp(`Embedded chunks:\\s+${total} of ${total}`),
    );
  });
});

describe('switching models', () => {
  it('re-embeds everything for the new model, and again when switching back', async () => {
    sample();
    await run(['index', tree]);
    const toBge = await run(['index', '--model', 'bge-small', tree]);
    expect(toBge.stdout).toContain("The index used 'minilm'. Switching to 'bge-small'");
    expect(toBge.stdout).toContain('all 3 chunks will be embedded again');
    expect((await run(['status'])).stdout).toMatch(/Embedding model:\s+bge-small/);
    // Without --model the index keeps the model it has.
    const plain = await run(['index', tree]);
    expect(plain.stdout).toContain('already have embeddings (bge-small)');

    const back = await run(['index', '--model', 'minilm', tree]);
    expect(back.stdout).toContain("Switching to 'minilm'");
    expect((await run(['status'])).stdout).toMatch(/Embedding model:\s+minilm/);
  });

  it('does not switch silently when the index model is no longer installed', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['index', tree], { embedders: fakeProvider(['bge-small']) });
    expect(res.stdout).toContain("the index uses 'minilm', which is not installed");
    expect((await run(['status'])).stdout).toMatch(/Embedding model:\s+minilm/);
  });
});

describe('semantic search', () => {
  it('finds the closest chunk and shows the same fields as keyword search', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'semantic', 'brake pads squeal']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Semantic search (model minilm, 3 chunks)');
    expect(res.stdout).toMatch(/1\. car\.md:1\s+\(score 0\.\d\d\)/);
    expect(res.stdout.indexOf('car.md')).toBeLessThan(res.stdout.indexOf('garden.md'));
  });

  it('--json carries the mode and the model and the same keys as keyword mode', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'semantic', '--json', '--limit', '2', 'garage']);
    const hits = JSON.parse(res.stdout) as Record<string, unknown>[];
    expect(hits).toHaveLength(2);
    expect(Object.keys(hits[0]!)).toEqual([
      'rank',
      'path',
      'root',
      'absolutePath',
      'startLine',
      'endLine',
      'location',
      'score',
      'snippet',
      'mode',
      'model',
    ]);
    expect(hits[0]).toMatchObject({ rank: 1, path: 'car.md', mode: 'semantic', model: 'minilm' });
  });

  it('--limit and --path work', async () => {
    writeTree(tree, { 'a/x.txt': 'shared words here', 'b/y.txt': 'shared words here too' });
    await run(['index', tree]);
    const limited = await run(['search', '--mode', 'semantic', '--limit', '1', 'shared words']);
    expect(limited.stdout.match(/\.txt:/g)).toHaveLength(1);
    const scoped = await run([
      'search',
      '--mode',
      'semantic',
      '--json',
      '--path',
      path.join(tree, 'b'),
      'shared words',
    ]);
    const hits = JSON.parse(scoped.stdout) as { path: string }[];
    expect(hits.map((h) => h.path)).toEqual(['b/y.txt']);
  });

  it('hybrid is the default when a model is installed and the index has vectors', async () => {
    sample();
    await run(['index', tree]);
    const implicit = await run(['search', 'garage']);
    const explicit = await run(['search', '--mode', 'hybrid', 'garage']);
    expect(implicit.stdout).toBe(explicit.stdout);
    expect(implicit.stdout).toContain('Hybrid search');
    const json = JSON.parse((await run(['search', '--json', 'garage'])).stdout) as {
      mode: string;
    }[];
    expect(json[0]?.mode).toBe('hybrid');
  });

  it('the default is a silent keyword search when there is no model or no vectors', async () => {
    sample();
    await run(['index', tree, '--no-embed']);
    const keyword = await run(['search', '--mode', 'keyword', 'garage']);
    const implicit = await run(['search', 'garage']);
    expect(implicit.stdout).toBe(keyword.stdout);
    expect(implicit.stderr).toBe('');
    expect(keyword.stdout).toContain('[garage]');
    const noModel = await dowse(['search', 'garage'], { home, embedders: fakeProvider([]) });
    expect(noModel.stdout).toBe(keyword.stdout);
    expect(noModel.stderr).toBe('');
  });

  it('keyword mode keeps its output and its JSON keys', async () => {
    sample();
    await run(['index', tree]);
    const json = JSON.parse(
      (await run(['search', '--mode', 'keyword', '--json', 'garage'])).stdout,
    ) as object[];
    expect(Object.keys(json[0]!)).toEqual([
      'rank',
      'path',
      'root',
      'absolutePath',
      'startLine',
      'endLine',
      'location',
      'score',
      'snippet',
      'mode',
    ]);
  });

  it('rejects a bad mode', async () => {
    const res = await run(['search', '--mode', 'fuzzy', 'x']);
    expect(res.code).toBe(2);
  });

  it('reports a query with nothing searchable as bad usage', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'semantic', '?? ... !!']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('no searchable words');
  });

  it('cuts a very long query instead of failing', async () => {
    sample();
    await run(['index', tree]);
    const provider = fakeProvider();
    const long = 'garage '.repeat(50_000);
    const res = await run(['search', '--mode', 'semantic', long], { embedders: provider });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('car.md');
  });

  it('closes the embedder after a search', async () => {
    sample();
    await run(['index', tree]);
    const provider = fakeProvider();
    await run(['search', '--mode', 'semantic', 'garage'], { embedders: provider });
    expect(provider.opened[0]!.closed).toBe(true);
  });
});

describe('semantic search edge cases', () => {
  it('on an empty setup with no model says which command to run, exit 1', async () => {
    const res = await run(['search', '--mode', 'semantic', 'anything'], {
      embedders: fakeProvider([]),
    });
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no embedding model is installed');
    expect(res.stderr).toContain('dowse model download');
    // Saying so must not create a database.
    expect(existsSync(path.join(home, 'dowse.db'))).toBe(false);
  });

  it('with a model but nothing indexed says nothing is indexed, exit 0', async () => {
    const res = await run(['search', '--mode', 'semantic', 'anything']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Nothing is indexed yet');
    const json = await run(['search', '--mode', 'semantic', '--json', 'anything']);
    expect(JSON.parse(json.stdout)).toEqual([]);
  });

  it('with chunks but no vectors says to run index, exit 1', async () => {
    sample();
    await run(['index', '--no-embed', tree]);
    const res = await run(['search', '--mode', 'semantic', 'garage']);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no embeddings yet');
  });

  it('names the model the index uses when that model is not installed', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'semantic', 'garage'], {
      embedders: fakeProvider(['bge-small']),
    });
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("'minilm' is not installed");
    expect(res.stderr).toContain('dowse model download --model minilm');
  });

  it('uses the model the index has, not whichever is installed first', async () => {
    sample();
    await run(['index', '--model', 'bge-small', tree]);
    const provider = fakeProvider();
    const res = await run(['search', '--mode', 'semantic', 'garage'], { embedders: provider });
    expect(res.stdout).toContain('model bge-small');
    expect(provider.opened.map((e) => e.modelId)).toEqual(['bge-small']);
  });

  it('gives a clear error when the model produces another dimension', async () => {
    sample();
    await run(['index', tree]);
    const other: EmbedderProvider = {
      isInstalled: () => true,
      open: () => Promise.resolve(new FakeEmbedder('minilm', 32)),
    };
    const res = await run(['search', '--mode', 'semantic', 'garage'], { embedders: other });
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/16-dimensional vectors but minilm makes 32/);
  });

  it('warns on stderr when some chunks still have no embedding', async () => {
    sample();
    await run(['index', tree]);
    writeFileSync(path.join(tree, 'new.md'), 'a new note about garage doors\n');
    await run(['index', '--no-embed', tree]);
    const res = await run(['search', '--mode', 'semantic', 'garage']);
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('1 of 4 chunks have no embedding yet');
  });
});

describe('model commands', () => {
  it('model status lists both models and the one the index uses', async () => {
    const before = await run(['model', 'status']);
    expect(before.stdout).toContain('minilm (Xenova/all-MiniLM-L6-v2, q8): installed');
    expect(before.stdout).toContain('The index uses: no model yet');
    sample();
    await run(['index', tree]);
    const after = await run(['model', 'status']);
    expect(after.stdout).toContain('The index uses: minilm (fake, 16 dimensions)');
  });

  it('shows usage for a missing or unknown subcommand', async () => {
    expect((await run(['model'])).code).toBe(2);
    expect((await run(['model', 'remove'])).code).toBe(2);
    expect((await run(['model', 'download', '--model', 'nope', '--yes'])).code).toBe(2);
  });
});
