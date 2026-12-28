// A document worker that says it is ready and then never answers, to test the time limit.
import { parentPort } from 'node:worker_threads';
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', () => {});
