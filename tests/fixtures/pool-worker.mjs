// A stand-in worker for the pool tests: "embeds" each text as [length], fails on the word "fail".
import { parentPort, workerData } from 'node:worker_threads';

if (workerData.crashOnStart) throw new Error('cannot start');
parentPort.postMessage({ type: 'ready' });
parentPort.on('message', ({ id, texts }) => {
  if (texts.includes('fail')) {
    parentPort.postMessage({ type: 'failed', id, message: 'asked to fail' });
    return;
  }
  if (texts.includes('crash')) process.exit(3);
  const vectors = texts.map((t) => new Float32Array([t.length]));
  parentPort.postMessage(
    { type: 'done', id, vectors },
    vectors.map((v) => v.buffer),
  );
});
