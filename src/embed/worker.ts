// Runs inside a worker thread: one single-threaded ONNX session per worker.
import { parentPort, workerData } from 'node:worker_threads';
import type { ModelManifest } from '../model/manifest.js';
import { loadExtractor } from './transformers.js';

export interface WorkerInit {
  home: string;
  manifest: ModelManifest;
}

export interface WorkerRequest {
  id: number;
  texts: string[];
}

export type WorkerReply =
  | { type: 'ready' }
  | { type: 'done'; id: number; vectors: Float32Array[] }
  | { type: 'failed'; id: number; message: string };

const port = parentPort;
if (!port) throw new Error('worker.ts must run inside a worker thread');
const init = workerData as WorkerInit;

try {
  const extract = await loadExtractor(init.home, init.manifest, 1);
  port.on('message', (request: WorkerRequest) => {
    extract(request.texts).then(
      (vectors) => {
        const reply: WorkerReply = { type: 'done', id: request.id, vectors };
        port.postMessage(
          reply,
          vectors.map((v) => v.buffer as ArrayBuffer),
        );
      },
      (error: unknown) => {
        const reply: WorkerReply = {
          type: 'failed',
          id: request.id,
          message: error instanceof Error ? error.message : String(error),
        };
        port.postMessage(reply);
      },
    );
  });
  port.postMessage({ type: 'ready' } satisfies WorkerReply);
} catch (error) {
  port.postMessage({
    type: 'failed',
    id: -1,
    message: error instanceof Error ? error.message : String(error),
  } satisfies WorkerReply);
}
