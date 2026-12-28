// Runs inside a worker thread: reads one PDF or Word document at a time. The libraries are
// loaded here, on the first document, and nowhere else, so a run that indexes only text files
// never loads them. The main thread decides how long a document may take and ends this thread if
// it takes longer.
import { parentPort } from 'node:worker_threads';
import type { DocumentLimits, ExtractResult } from './types.js';

export interface DocumentJob {
  id: number;
  kind: 'pdf' | 'docx';
  data: Uint8Array;
  limits: DocumentLimits;
}

export type DocumentReply =
  | { type: 'ready' }
  | { type: 'done'; id: number; result: ExtractResult }
  | { type: 'failed'; id: number; message: string };

const port = parentPort;
if (!port) throw new Error('documentWorker.ts must run inside a worker thread');

port.on('message', (job: DocumentJob) => {
  run(job).then(
    (result) => port.postMessage({ type: 'done', id: job.id, result } satisfies DocumentReply),
    (error: unknown) =>
      port.postMessage({
        type: 'failed',
        id: job.id,
        message: error instanceof Error ? error.message : String(error),
      } satisfies DocumentReply),
  );
});

async function run(job: DocumentJob): Promise<ExtractResult> {
  if (job.kind === 'pdf') {
    const { extractPdf } = await import('./pdf.js');
    return extractPdf(job.data, job.limits);
  }
  const { extractDocx } = await import('./docx.js');
  return extractDocx(job.data, job.limits);
}

port.postMessage({ type: 'ready' } satisfies DocumentReply);
