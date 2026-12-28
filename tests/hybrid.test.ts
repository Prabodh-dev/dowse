import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/embed/fake.js';
import type { EmbedderProvider } from '../src/embed/types.js';
import { collect, groupByFile } from '../src/search/group.js';
import { buildFtsQuery } from '../src/search/query.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';

let home: string;
let tree: string;

beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(cleanupTempDirs);

const run = (args: string[], embedders: EmbedderProvider = fakeProvider()) =>
  dowse(args, { home, embedders });

function sample(): void {
  writeTree(tree, {
    'garden.md': 'tomatoes basil watering morning garden\n',
    'car.md': 'brake pads squeal garage rotors\n',
    'budget.md': 'quarterly spending review invoices forecast\n',
  });
}

/** One file with many passages that all contain the same word, and one with a single passage. */
function longFile(): void {
  const lines = Array.from(
    { length: 60 },
    (_, i) => `line ${i + 1} mentions the lighthouse and some other filler words for padding`,
  );
  writeTree(tree, { 'long.txt': lines.join('\n'), 'short.txt': 'one lighthouse only\n' });
}

describe('results grouped by file', () => {
  it('shows one result per file by default and every passage with --chunks', async () => {
    longFile();
    await run(['index', tree, '--no-embed']);
    const grouped = JSON.parse((await run(['search', 'lighthouse', '--json'])).stdout) as {
      path: string;
    }[];
    expect(grouped.map((h) => h.path).sort()).toEqual(['long.txt', 'short.txt']);
    const chunks = JSON.parse(
      (await run(['search', 'lighthouse', '--chunks', '--json', '--limit', '50'])).stdout,
    ) as { path: string }[];
    expect(chunks.filter((h) => h.path === 'long.txt').length).toBeGreaterThan(1);
  });

  it('applies --limit to files, not to passages', async () => {
    longFile();
    await run(['index', tree, '--no-embed']);
    const res = JSON.parse(
      (await run(['search', 'lighthouse', '--limit', '2', '--json'])).stdout,
    ) as {
      path: string;
    }[];
    expect(res).toHaveLength(2);
    expect(new Set(res.map((h) => h.path)).size).toBe(2);
  });

  it('applies the same grouping to semantic search', async () => {
    longFile();
    await run(['index', tree]);
    const res = JSON.parse(
      (await run(['search', '--mode', 'semantic', 'lighthouse', '--json', '--limit', '5'])).stdout,
    ) as { path: string }[];
    expect(res.map((h) => h.path).sort()).toEqual(['long.txt', 'short.txt']);
  });

  it('keeps the best passage of a file, with its own line range', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1} filler words for padding`);
    lines[49] = 'line 50 has the rare zebra word';
    writeTree(tree, { 'long.txt': lines.join('\n'), 'other.txt': 'another file with zebra\n' });
    await run(['index', tree, '--no-embed']);
    const hits = JSON.parse((await run(['search', 'zebra line', '--json'])).stdout) as {
      path: string;
      startLine: number;
      endLine: number;
    }[];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.path).toBe('long.txt');
    expect(hits[0]!.startLine).toBeLessThanOrEqual(50);
    expect(hits[0]!.endLine).toBeGreaterThanOrEqual(50);
  });
});

describe('hybrid search', () => {
  it('fuses the two rankings and reports the rank each retriever gave', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'hybrid', '--json', 'garage']);
    expect(res.code).toBe(0);
    const hits = JSON.parse(res.stdout) as Record<string, unknown>[];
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
      'ranks',
    ]);
    expect(hits[0]).toMatchObject({
      rank: 1,
      path: 'car.md',
      mode: 'hybrid',
      model: 'minilm',
      ranks: { keyword: 1, semantic: expect.any(Number) as number },
    });
    // The other files have no "garage" in them: only the semantic retriever returned them.
    const others = hits.slice(1) as { ranks: { keyword: number | null } }[];
    expect(others.length).toBeGreaterThan(0);
    for (const hit of others) expect(hit.ranks.keyword).toBeNull();
  });

  it('prints a header and the ranks in the terminal output', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'hybrid', 'garage']);
    expect(res.stdout).toContain('Hybrid search (keyword and meaning, model minilm, 3 chunks)');
    expect(res.stdout).toMatch(/1\. car\.md:1\s+\(score 0\.\d{4}; keyword #1, semantic #\d\)/);
    expect(res.stdout).toContain('[garage]'); // the keyword snippet with the matched word marked
  });

  it('finds a passage that only the semantic retriever returns', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'hybrid', '--json', 'zzzunseenword']);
    const hits = JSON.parse(res.stdout) as { ranks: { keyword: number | null } }[];
    expect(hits.length).toBe(3);
    for (const hit of hits) expect(hit.ranks.keyword).toBeNull();
  });

  it('works with --limit, --chunks and --path', async () => {
    writeTree(tree, { 'a/x.txt': 'shared words here', 'b/y.txt': 'shared words here too' });
    await run(['index', tree]);
    const limited = JSON.parse(
      (await run(['search', '--mode', 'hybrid', '--limit', '1', '--json', 'shared words'])).stdout,
    ) as unknown[];
    expect(limited).toHaveLength(1);
    const scoped = JSON.parse(
      (
        await run([
          'search',
          '--mode',
          'hybrid',
          '--json',
          '--path',
          path.join(tree, 'b'),
          'shared words',
        ])
      ).stdout,
    ) as { path: string }[];
    expect(scoped.map((h) => h.path)).toEqual(['b/y.txt']);
    const chunks = await run(['search', '--mode', 'hybrid', '--chunks', 'shared words']);
    expect(chunks.code).toBe(0);
  });

  it('closes the embedder it opened', async () => {
    sample();
    await run(['index', tree]);
    const provider = fakeProvider();
    await run(['search', '--mode', 'hybrid', 'garage'], provider);
    expect(provider.opened).toHaveLength(1);
    expect(provider.opened[0]!.closed).toBe(true);
  });

  it('is a keyword search with a note when no model is installed (exit 0)', async () => {
    sample();
    await run(['index', tree, '--no-embed']);
    const res = await run(['search', '--mode', 'hybrid', '--json', 'garage'], fakeProvider([]));
    expect(res.code).toBe(0);
    expect(res.stderr).toBe(
      'note: searching by keyword only (no embedding model is installed, so semantic search is not available. Run: dowse model download)\n',
    );
    const hits = JSON.parse(res.stdout) as { path: string; mode: string; ranks?: unknown }[];
    expect(hits.map((h) => h.path)).toEqual(['car.md']);
    expect(hits[0]?.mode).toBe('keyword');
    expect(hits[0]).not.toHaveProperty('ranks');
  });

  it('is a keyword search with a note when the index has no vectors yet', async () => {
    sample();
    await run(['index', tree, '--no-embed']);
    const res = await run(['search', '--mode', 'hybrid', 'garage']);
    expect(res.code).toBe(0);
    expect(res.stderr).toContain(
      'note: searching by keyword only (the index has no embeddings yet',
    );
    expect(res.stdout).toContain('car.md');
    expect(res.stdout).not.toContain('Hybrid search');
  });

  it('is a keyword search with a note when the index model is not installed', async () => {
    sample();
    await run(['index', tree]);
    const res = await run(['search', '--mode', 'hybrid', 'garage'], fakeProvider(['bge-small']));
    expect(res.code).toBe(0);
    expect(res.stderr).toContain("the embedding model 'minilm' is not installed");
    expect(res.stdout).toContain('car.md');
  });

  it('says nothing is indexed, without a database and without failing', async () => {
    const res = await run(['search', '--mode', 'hybrid', 'anything']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Nothing is indexed yet');
    const none = await run(['search', '--mode', 'hybrid', '--json', 'anything']);
    expect(JSON.parse(none.stdout)).toEqual([]);
  });

  it('semantic mode still fails clearly without a model', async () => {
    sample();
    await run(['index', tree, '--no-embed']);
    const res = await run(['search', '--mode', 'semantic', 'garage'], fakeProvider([]));
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no embedding model is installed');
  });

  it('rejects a query with nothing searchable', async () => {
    const res = await run(['search', '--mode', 'hybrid', '?? !!']);
    expect(res.code).toBe(2);
  });
});

describe('grouping helpers', () => {
  const chunk = (absPath: string, n: number) => ({ absPath, n });

  it('groupByFile keeps the first chunk of each file in order', () => {
    const grouped = groupByFile([chunk('a', 1), chunk('b', 2), chunk('a', 3), chunk('c', 4)]);
    expect(grouped.map((g) => g.n)).toEqual([1, 2, 4]);
    expect(groupByFile([])).toEqual([]);
  });

  it('collect asks for more chunks until enough files are known', () => {
    const all = [
      ...Array.from({ length: 100 }, (_, i) => chunk('a', i)),
      chunk('b', 100),
      chunk('c', 101),
    ];
    const asked: number[] = [];
    const out = collect(
      (depth) => {
        asked.push(depth);
        return all.slice(0, depth);
      },
      3,
      true,
    );
    expect(out.map((o) => o.absPath)).toEqual(['a', 'b', 'c']);
    expect(asked.length).toBeGreaterThan(1);
  });

  it('collect stops when the retriever has nothing more', () => {
    const out = collect((depth) => [chunk('a', 1)].slice(0, depth), 5, true);
    expect(out).toHaveLength(1);
  });

  it('collect does not group when asked not to', () => {
    const all = [chunk('a', 1), chunk('a', 2), chunk('b', 3)];
    expect(collect((d) => all.slice(0, d), 2, false)).toHaveLength(2);
    expect(collect((d) => all.slice(0, d), 2, false).map((c) => c.absPath)).toEqual(['a', 'a']);
  });
});

describe('the query for any word', () => {
  it('joins the words with OR and keeps phrases and prefixes', () => {
    expect(buildFtsQuery('hello world', 'any')).toBe('"hello" OR "world"');
    expect(buildFtsQuery('"exact phrase" conf*', 'any')).toBe('"exact phrase" OR "conf"*');
    expect(buildFtsQuery('hello world', 'all')).toBe('"hello" "world"');
    expect(buildFtsQuery('---', 'any')).toBeNull();
  });
});
