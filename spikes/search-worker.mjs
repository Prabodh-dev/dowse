import { parentPort, workerData } from 'node:worker_threads';
import { topK } from './search-core.mjs';

const { buf, dims, start, end, k } = workerData;
const data = new Float32Array(buf);
parentPort.postMessage('ready');
parentPort.on('message', ({ query }) => {
  parentPort.postMessage({ top: topK(data, dims, start, end, query, k) });
});
