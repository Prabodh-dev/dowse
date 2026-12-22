// One worker thread of the benchmark pool: one single-threaded session, answers batches of text.
import { parentPort, workerData } from 'node:worker_threads';
import { loadEmbedder } from './embedder.mjs';

try {
  const embedder = await loadEmbedder({ ...workerData, threads: 1 });
  parentPort.on('message', async (request) => {
    try {
      const vectors = await embedder.embed(request.texts);
      parentPort.postMessage({ type: 'done', id: request.id, vectors });
    } catch (error) {
      parentPort.postMessage({ type: 'failed', id: request.id, message: String(error) });
    }
  });
  parentPort.postMessage({ type: 'ready' });
} catch (error) {
  parentPort.postMessage({ type: 'failed', id: -1, message: String(error?.stack ?? error) });
}
