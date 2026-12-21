import { describe, expect, it } from 'vitest';
import { WorkerPool, workerCount } from '../src/embed/pool.js';

const worker = new URL('./fixtures/pool-worker.mjs', import.meta.url);

describe('workerCount', () => {
  it('defaults to min(4, cpus - 1) and at least one', () => {
    expect(workerCount({}, 1)).toBe(1);
    expect(workerCount({}, 2)).toBe(1);
    expect(workerCount({}, 4)).toBe(3);
    expect(workerCount({}, 64)).toBe(4);
  });

  it('can be set with DOWSE_WORKERS', () => {
    expect(workerCount({ DOWSE_WORKERS: '2' }, 64)).toBe(2);
    expect(workerCount({ DOWSE_WORKERS: '' }, 8)).toBe(4);
    expect(() => workerCount({ DOWSE_WORKERS: '0' })).toThrow(/DOWSE_WORKERS/);
    expect(() => workerCount({ DOWSE_WORKERS: 'many' })).toThrow(/DOWSE_WORKERS/);
  });
});

describe('WorkerPool', () => {
  it('returns results in the order of the batches', async () => {
    const pool = await WorkerPool.start(worker, 3, {});
    try {
      expect(pool.size).toBe(3);
      const batches = Array.from({ length: 20 }, (_, i) => ['x'.repeat(i + 1)]);
      const out = await pool.run(batches);
      expect(out.map((b) => b[0]![0])).toEqual(batches.map((b) => b[0]!.length));
    } finally {
      await pool.close();
    }
  });

  it('reports a failing batch as an error and stays usable', async () => {
    const pool = await WorkerPool.start(worker, 2, {});
    try {
      await expect(pool.run([['ok'], ['fail']])).rejects.toThrow(/asked to fail/);
      await expect(pool.run([['fine']])).resolves.toHaveLength(1);
    } finally {
      await pool.close();
    }
  });

  it('turns a worker that dies into an error, not a hang', async () => {
    const pool = await WorkerPool.start(worker, 1, {});
    try {
      await expect(pool.run([['crash']])).rejects.toThrow(/worker stopped/);
      await expect(pool.run([['again']])).rejects.toThrow(/worker stopped/);
    } finally {
      await pool.close();
    }
  });

  it('fails to start, and cleans up, when a worker cannot load', async () => {
    await expect(WorkerPool.start(worker, 2, { crashOnStart: true })).rejects.toThrow(
      /cannot start/,
    );
  });

  it('refuses work after close', async () => {
    const pool = await WorkerPool.start(worker, 1, {});
    await pool.close();
    await expect(pool.run([['x']])).rejects.toThrow(/closed/);
  });
});
