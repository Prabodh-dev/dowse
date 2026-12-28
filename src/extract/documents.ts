import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { CliError } from '../errors.js';
import { systemClock, type Clock, type Timer } from '../watch/clock.js';
import { documentKind } from './kinds.js';
import type { DocumentJob, DocumentReply } from './documentWorker.js';
import {
  DEFAULT_DOCUMENT_LIMITS,
  type DocumentLimits,
  type ExtractInput,
  type ExtractResult,
  type Extractor,
} from './types.js';

/**
 * Bump this when the text that comes out of a document changes (a new reader, a changed
 * paragraph rule). Every PDF and docx is then read again by the next `dowse index`.
 */
export const DOCUMENT_EXTRACTOR_VERSION = '1';

/** After this many documents the worker is replaced, so a slow leak in a library cannot grow. */
const DOCUMENTS_PER_WORKER = 200;
/** The most memory a worker thread may use for its JavaScript heap. */
const WORKER_HEAP_MB = 1536;

export interface DocumentExtractorOptions {
  limits?: DocumentLimits;
  /** Names the chunk settings the sections are cut with, so that changing them re-reads documents. */
  chunkerId?: string;
  /** The worker script. Tests use it to put in a worker that never answers. */
  workerUrl?: URL;
  clock?: Clock;
}

/** The compiled worker next to this file, or in dist/ when the source is being run by a test. */
function defaultWorkerUrl(): URL {
  const here = new URL('./documentWorker.js', import.meta.url);
  if (existsSync(fileURLToPath(here))) return here;
  const built = new URL('../../dist/extract/documentWorker.js', import.meta.url);
  if (existsSync(fileURLToPath(built))) return built;
  throw new CliError('the document worker is missing. Run: pnpm build');
}

interface Pending {
  id: number;
  resolve(result: ExtractResult): void;
  timer: Timer;
}

/**
 * Reads PDF and Word documents in a worker thread. A document that takes too long, runs the
 * worker out of memory, crashes it or is not a document at all comes back as a skip with a
 * reason; nothing a document contains can hang or end the main process.
 */
export class DocumentExtractor implements Extractor {
  readonly name = 'documents';
  readonly version: string;
  /** How many worker threads have been started (tests read this). */
  workersStarted = 0;
  private readonly limits: DocumentLimits;
  private readonly clock: Clock;
  private readonly workerUrl: URL | undefined;
  private worker: Worker | undefined;
  private served = 0;
  private nextId = 1;
  private current: Pending | undefined;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: DocumentExtractorOptions = {}) {
    this.limits = options.limits ?? DEFAULT_DOCUMENT_LIMITS;
    this.clock = options.clock ?? systemClock;
    this.workerUrl = options.workerUrl;
    this.version = `${DOCUMENT_EXTRACTOR_VERSION}+${options.chunkerId ?? 'default'}`;
  }

  handles(relPath: string): boolean {
    return documentKind(relPath) !== undefined;
  }

  extract({ relPath, data }: ExtractInput): Promise<ExtractResult> {
    const kind = documentKind(relPath);
    if (!kind) return Promise.resolve({ kind: 'skip', reason: 'unsupported' });
    // One document at a time: a second request waits for the first.
    const run = this.chain.then(() => this.runJob(kind, data));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private start(): Worker {
    const worker = new Worker(this.workerUrl ?? defaultWorkerUrl(), {
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    this.workersStarted++;
    this.served = 0;
    worker.on('message', (reply: DocumentReply) => this.onMessage(worker, reply));
    worker.on('error', (error: Error & { code?: string }) => {
      const memory = error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      this.finish(worker, { kind: 'skip', reason: memory ? 'tooBigWhenUnpacked' : 'corrupt' });
      this.discard(worker);
    });
    worker.on('exit', () => {
      this.finish(worker, { kind: 'skip', reason: 'corrupt' });
      if (this.worker === worker) this.worker = undefined;
    });
    this.worker = worker;
    return worker;
  }

  private onMessage(worker: Worker, reply: DocumentReply): void {
    if (reply.type === 'ready') return;
    if (reply.type === 'done') this.finish(worker, reply.result);
    else this.finish(worker, { kind: 'skip', reason: 'corrupt' });
  }

  /** Answers the document being read, if it is this worker's. */
  private finish(worker: Worker, result: ExtractResult): void {
    const pending = this.current;
    if (!pending || this.worker !== worker) return;
    this.current = undefined;
    pending.timer.cancel();
    pending.resolve(result);
  }

  private discard(worker: Worker): void {
    if (this.worker === worker) this.worker = undefined;
    void worker.terminate().catch(() => undefined);
  }

  private runJob(kind: 'pdf' | 'docx', data: Buffer): Promise<ExtractResult> {
    if (this.worker && this.served >= DOCUMENTS_PER_WORKER) this.discard(this.worker);
    const worker = this.worker ?? this.start();
    this.served++;
    return new Promise<ExtractResult>((resolve) => {
      const id = this.nextId++;
      const timer = this.clock.setTimeout(() => {
        if (this.current?.id !== id) return;
        this.current = undefined;
        this.discard(worker);
        resolve({ kind: 'skip', reason: 'timedOut' });
      }, this.limits.timeoutMs);
      this.current = { id, resolve, timer };
      // The worker gets its own copy: the main thread keeps the buffer for the hash.
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const job: DocumentJob = { id, kind, data: copy, limits: this.limits };
      worker.postMessage(job, [copy.buffer]);
    });
  }

  /** Ends the worker thread. The extractor can be used again afterwards (it starts a new one). */
  async close(): Promise<void> {
    await this.chain;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) await worker.terminate();
  }
}
