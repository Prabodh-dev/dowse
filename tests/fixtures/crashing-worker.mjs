// A document worker that dies as soon as it gets a document, to test that a crash is survived.
import { parentPort } from 'node:worker_threads';
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', () => {
  throw new Error('the worker crashed');
});
