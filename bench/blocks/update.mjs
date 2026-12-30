// What a change costs: re-indexing after one file changed, and the watcher noticing a new file.
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import path from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { repoRoot } from '../lib/machine.mjs';
import { cli, cliPath, envFor, hookPath, timedCli } from '../lib/run.mjs';
import { median, round } from '../lib/stats.mjs';

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Re-indexes after one file of the tree changed (a paragraph added), `trials` times with a
 * different file each time, and once with nothing changed. Uses the real model, so the changed
 * chunks are really embedded.
 */
export function incrementalIndex({ home, tree, trials = 3, firstFile = 0, cache = 'off' }) {
  const env = { DOWSE_VECTOR_CACHE: cache };
  // With the cache on, the first run writes the file the earlier runs left stale; that is not timed.
  if (cache === 'on') timedCli(['index', tree], { home, env });
  const idle = timedCli(['index', tree], { home, env });
  if (idle.status !== 0) throw new Error(`index failed: ${idle.stderr}`);
  const changed = [];
  for (let i = 0; i < trials; i++) {
    const file = path.join(tree, `f${(firstFile + i) * 7}.txt`);
    appendFileSync(
      file,
      `\nThis paragraph was added by the benchmark number ${i}. It mentions a lighthouse keeper and a ` +
        'harbour tide table so that it is cut into at least one new passage of the file.\n',
    );
    const run = timedCli(['index', tree], { home, env });
    if (run.status !== 0) throw new Error(`index failed: ${run.stderr}`);
    const summary = /added (\d+), updated (\d+), unchanged (\d+)/.exec(run.stdout);
    changed.push({
      ms: round(run.ms),
      updated: Number(summary?.[2]),
      unchanged: Number(summary?.[3]),
      chunksEmbedded: Number(/Embedding (\d+) chunks/.exec(run.stdout)?.[1] ?? 0),
    });
  }
  return {
    nothingChangedMs: round(idle.ms),
    changedMedianMs: round(median(changed.map((c) => c.ms))),
    trials: changed,
  };
}

/** Starts `dowse watch`, resolves when it says it is watching. */
function startWatcher({ home, tree, stopFile, rssFile }) {
  const child = spawn(
    process.execPath,
    [
      '--import',
      new URL(`file://${hookPath.startsWith('/') ? '' : '/'}${hookPath.replaceAll('\\', '/')}`)
        .href,
      cliPath,
      'watch',
      tree,
    ],
    {
      env: envFor(home, { DOWSE_WATCH_STOP_FILE: stopFile, DOWSE_BENCH_RSS: rssFile }),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`the watcher never said it was watching:\n${output}`)),
      120000,
    );
    const poll = setInterval(() => {
      if (output.includes('Watching ')) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }
    }, 50);
    child.on('exit', () => {
      clearTimeout(timer);
      clearInterval(poll);
      reject(new Error(`the watcher stopped early:\n${output}`));
    });
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  return { child, ready, exited };
}

/** Polls `dowse search` until `word` is found (or not found, when `gone`); returns the ms it took. */
function waitFor({ home, word, gone = false, since, limitMs = 60000 }) {
  for (;;) {
    const res = timedCli(['search', '--mode', 'keyword', '--json', word], { home });
    const found =
      res.status === 0 && res.stdout.trim().startsWith('[') && JSON.parse(res.stdout).length > 0;
    if (found !== gone) return performance.now() - since;
    if (performance.now() - since > limitMs)
      throw new Error(`'${word}' was not ${gone ? 'removed' : 'found'} in time`);
    pause(50);
  }
}

/**
 * Time from saving a file until `dowse search` finds it, with the watcher running, for a text
 * file and a PDF. The poll costs about one search (50 to 100 ms), so the numbers are good to
 * about that much. Also returns the watcher's peak memory (it is stopped through its stop file).
 */
export async function watcherLatency({ home, tree, work, trials = 3 }) {
  const stopFile = path.join(work, 'watch-stop');
  const rssFile = path.join(work, 'watch-rss.txt');
  rmSync(stopFile, { force: true });
  const watcher = startWatcher({ home, tree, stopFile, rssFile });
  const text = [];
  const pdf = [];
  try {
    await watcher.ready;
    pause(1500); // let the catch-up pass and the first events settle
    const fixture = path.join(repoRoot, 'tests', 'fixtures', 'documents', 'report.pdf');
    for (let i = 0; i < trials; i++) {
      const word = `benchmarkmarker${i}x`;
      const file = path.join(tree, `bench-note-${i}.txt`);
      const start = performance.now();
      writeFileSync(file, `A note about ${word} and the harbour ferry timetable.\n`);
      text.push(round(waitFor({ home, word, since: start })));
    }
    for (let i = 0; i < trials; i++) {
      const target = path.join(tree, 'bench-report.pdf');
      const start = performance.now();
      copyFileSync(fixture, target);
      pdf.push(round(waitFor({ home, word: 'wheelchairs', since: start })));
      rmSync(target);
      waitFor({ home, word: 'wheelchairs', gone: true, since: performance.now() });
    }
  } finally {
    writeFileSync(stopFile, 'stop');
    await Promise.race([watcher.exited, new Promise((r) => setTimeout(r, 30000))]);
    watcher.child.kill();
    for (let i = 0; i < trials; i++)
      rmSync(path.join(tree, `bench-note-${i}.txt`), { force: true });
  }
  const peak = existsSync(rssFile) ? Number(readFileSync(rssFile, 'utf8')) : null;
  return {
    textFileMs: text,
    textFileMedianMs: round(median(text)),
    pdfMs: pdf,
    pdfMedianMs: round(median(pdf)),
    watcherPeakRssMiB: peak === null ? null : round(peak),
  };
}

/** Peak memory of an idle watcher on an index: start, wait, stop. */
export async function watcherMemory({ home, tree, work }) {
  const stopFile = path.join(work, 'watch-stop-idle');
  const rssFile = path.join(work, 'watch-rss-idle.txt');
  rmSync(stopFile, { force: true });
  rmSync(rssFile, { force: true });
  const watcher = startWatcher({ home, tree, stopFile, rssFile });
  try {
    await watcher.ready;
    pause(2000);
  } finally {
    writeFileSync(stopFile, 'stop');
    await Promise.race([watcher.exited, new Promise((r) => setTimeout(r, 30000))]);
    watcher.child.kill();
  }
  return existsSync(rssFile) ? round(Number(readFileSync(rssFile, 'utf8'))) : null;
}

export { cli };
