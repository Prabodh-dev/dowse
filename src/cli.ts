#!/usr/bin/env node
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { checkNodeVersion } from './nodeVersion.js';
import { readPackage } from './pkg.js';

// Check the Node.js version before loading anything else. The SQLite binding is a native module
// and is imported dynamically (see store/index.ts), so an old Node.js gets this message instead
// of a crash.
const check = checkNodeVersion(process.versions.node, readPackage().engines.node);
if (!check.ok) {
  process.stderr.write(`${check.message}\n`);
  process.exit(1);
}

const { run } = await import('./main.js');

// Ctrl+C asks long jobs to stop at the next safe point, so workers and the database are closed
// properly. A second Ctrl+C quits at once.
const interrupt = new AbortController();
process.on('SIGINT', () => {
  if (interrupt.signal.aborted) process.exit(130);
  interrupt.abort();
  process.stderr.write('\nStopping after the current step (press Ctrl+C again to quit now)...\n');
});

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  platform: process.platform,
  homedir: homedir(),
  stdout: process.stdout,
  stderr: process.stderr,
  stdoutIsTTY: process.stdout.isTTY,
  stdinIsTTY: process.stdin.isTTY,
  signal: interrupt.signal,
  confirm: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await rl.question(question);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  },
});
