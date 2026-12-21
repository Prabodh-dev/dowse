import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { CliError } from '../errors.js';

/** Default worker count: min(4, cpus - 1), never less than 1. DOWSE_WORKERS overrides it. */
export function workerCount(
  env: Readonly<Record<string, string | undefined>>,
  cpus = os.availableParallelism(),
): number {
  const raw = env['DOWSE_WORKERS'];
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 64) {
      throw new CliError(`DOWSE_WORKERS must be a whole number from 1 to 64, not '${raw}'`);
    }
    return n;
  }
  return Math.max(1, Math.min(4, cpus - 1));
}

interface Reply {
  type: 'ready' | 'done' | 'failed';
  id?: number;
  vectors?: Float32Array[];
  message?: string;
}

interface Job {
  id: number;
  texts: string[];
  resolve(vectors: Float32Array[]): void;
  reject(error: Error): void;
}

/**
 * A fixed set of worker threads that each answer one request at a time. The worker script
 * receives `workerData`, posts {type:'ready'} when it can work, and then answers
 * {id, texts} with {type:'done', id, vectors} or {type:'failed', id, message}.
 */
export class WorkerPool {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly queue: Job[] = [];
  private readonly active = new Map<Worker, Job>();
  private nextId = 1;
  private failure: Error | undefined;
  private closed = false;

  private constructor() {}

  static async start(url: URL, size: number, workerData: unknown): Promise<WorkerPool> {
    const pool = new WorkerPool();
    try {
      await Promise.all(Array.from({ length: size }, () => pool.spawn(url, workerData)));
    } catch (error) {
      await pool.close();
      throw error;
    }
    return pool;
  }

  get size(): number {
    return this.workers.length;
  }

  private spawn(url: URL, workerData: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(url, { workerData });
      this.workers.push(worker);
      let ready = false;
      worker.on('message', (reply: Reply) => {
        if (reply.type === 'ready') {
          ready = true;
          this.idle.push(worker);
          resolve();
          return;
        }
        if (!ready) {
          reject(
            new CliError(`could not start the embedding worker: ${reply.message ?? 'unknown'}`),
          );
          return;
        }
        const job = this.active.get(worker);
        this.active.delete(worker);
        if (job) {
          if (reply.type === 'done' && reply.vectors) job.resolve(reply.vectors);
          else job.reject(new CliError(`embedding failed: ${reply.message ?? 'unknown error'}`));
        }
        this.idle.push(worker);
        this.pump();
      });
      const onFailure = (error: Error): void => {
        const wrapped = new CliError(`an embedding worker stopped: ${error.message}`);
        if (!ready) reject(wrapped);
        this.fail(wrapped);
      };
      worker.on('error', onFailure);
      worker.on('exit', (code) => {
        if (!this.closed && code !== 0) onFailure(new Error(`exit code ${code}`));
      });
    });
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const job of this.active.values()) job.reject(error);
    this.active.clear();
    for (const job of this.queue.splice(0)) job.reject(error);
  }

  private pump(): void {
    while (this.queue.length > 0 && this.idle.length > 0) {
      const job = this.queue.shift()!;
      const worker = this.idle.pop()!;
      this.active.set(worker, job);
      worker.postMessage({ id: job.id, texts: job.texts });
    }
  }

  /** Embeds the batches in parallel; the result keeps the order of `batches`. */
  run(batches: readonly string[][]): Promise<Float32Array[][]> {
    if (this.closed) return Promise.reject(new CliError('the embedding workers are closed'));
    if (this.failure) return Promise.reject(this.failure);
    const jobs = batches.map(
      (texts) =>
        new Promise<Float32Array[]>((resolve, reject) => {
          this.queue.push({ id: this.nextId++, texts, resolve, reject });
        }),
    );
    this.pump();
    return Promise.all(jobs);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.splice(0);
    await Promise.all(this.workers.map((w) => w.terminate()));
    this.workers.length = 0;
    this.idle.length = 0;
  }
}
