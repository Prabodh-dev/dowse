// Spike C (speed): better-sqlite3 vs node:sqlite. For each binding: SQLite version, FTS5
// availability, inserting 100k rows (text + 384-float BLOB) in one transaction into a plain
// table and into an FTS5 table, and FTS5 MATCH query latency.
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { percentile, rng, round, writeResult } from './lib.mjs';

const ROWS = Number(process.env.DOWSE_SPIKE_ROWS ?? 100_000);
const QUERIES = Number(process.env.DOWSE_SPIKE_QUERIES ?? 300);
const require = createRequire(import.meta.url);

const rand = rng(7);
const vocab = Array.from({ length: 20000 }, (_, i) => `term${i.toString(36)}`);
const word = () => vocab[Math.floor(rand() ** 3 * vocab.length)]; // skewed: some words are common
const rows = Array.from({ length: ROWS }, (_, i) => ({
  id: i + 1,
  path: `/data/docs/file-${i % 5000}.txt`,
  text: Array.from({ length: 30 }, word).join(' '),
}));
const blob = Buffer.from(new Float32Array(384).fill(0.05).buffer);
const queries = Array.from({ length: QUERIES }, () =>
  rand() < 0.5 ? word() : `${word()} ${word()}`,
);

const warnings = [];
process.on('warning', (w) => warnings.push(`${w.name}: ${w.message}`));

// Thin adapters so both bindings run identical steps.
function openBetter(file) {
  const Database = require('better-sqlite3');
  const db = new Database(file);
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const st = db.prepare(sql);
      return { run: (...a) => st.run(...a), all: (...a) => st.all(...a) };
    },
    transaction: (fn) => db.transaction(fn)(),
    version: () => db.prepare('select sqlite_version() v').get().v,
    compileOptions: () => db.pragma('compile_options').map((r) => r.compile_options),
    close: () => db.close(),
  };
}

async function openNode(file) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const st = db.prepare(sql);
      return { run: (...a) => st.run(...a), all: (...a) => st.all(...a) };
    },
    transaction: (fn) => {
      db.exec('BEGIN');
      try {
        fn();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    version: () => db.prepare('select sqlite_version() v').get().v,
    compileOptions: () =>
      db
        .prepare('pragma compile_options')
        .all()
        .map((r) => r.compile_options),
    close: () => db.close(),
  };
}

async function measure(name, open) {
  const dir = mkdtempSync(join(tmpdir(), 'dowse-sqlite-'));
  const file = join(dir, `${name.replace(':', '-')}.db`);
  const out = { binding: name };
  try {
    const db = await open(file);
    out.sqliteVersion = db.version();
    out.fts5CompileOption = db.compileOptions().includes('ENABLE_FTS5');
    try {
      db.exec('CREATE VIRTUAL TABLE probe USING fts5(x)');
      out.fts5Works = true;
    } catch (e) {
      out.fts5Works = false;
      out.fts5Error = String(e.message);
    }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');

    db.exec('CREATE TABLE chunks (id INTEGER PRIMARY KEY, path TEXT, text TEXT, vec BLOB)');
    const ins = db.prepare('INSERT INTO chunks (id, path, text, vec) VALUES (?, ?, ?, ?)');
    let t = performance.now();
    db.transaction(() => {
      for (const r of rows) ins.run(r.id, r.path, r.text, blob);
    });
    let ms = performance.now() - t;
    out.insertPlainTable = {
      rows: ROWS,
      ms: round(ms, 0),
      rowsPerSecond: Math.round(ROWS / (ms / 1000)),
    };

    if (out.fts5Works) {
      db.exec('CREATE VIRTUAL TABLE fts USING fts5(text)');
      const insF = db.prepare('INSERT INTO fts (rowid, text) VALUES (?, ?)');
      t = performance.now();
      db.transaction(() => {
        for (const r of rows) insF.run(r.id, r.text);
      });
      ms = performance.now() - t;
      out.insertFts5Table = {
        rows: ROWS,
        ms: round(ms, 0),
        rowsPerSecond: Math.round(ROWS / (ms / 1000)),
      };

      const q = db.prepare('SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT 10');
      for (let i = 0; i < 20; i++) q.all(queries[i]);
      const samples = [];
      let returned = 0;
      let withResults = 0;
      for (const query of queries) {
        const s = performance.now();
        const n = q.all(query).length;
        samples.push(performance.now() - s);
        returned += n;
        if (n > 0) withResults++;
      }
      samples.sort((a, b) => a - b);
      out.ftsQuery = {
        queries: samples.length,
        p50Ms: round(percentile(samples, 50), 3),
        p99Ms: round(percentile(samples, 99), 3),
        queriesWithResults: withResults,
        totalRowsReturned: returned,
      };
    }
    db.close();
    out.dbFileMiB = round(statSync(file).size / 1048576, 1);
  } catch (e) {
    out.error = String(e?.stack ?? e)
      .split('\n')
      .slice(0, 4)
      .join('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

const bindings = [
  await measure('better-sqlite3', async (f) => openBetter(f)),
  await measure('node:sqlite', openNode),
];
await new Promise((resolve) => setImmediate(resolve)); // let pending warning events fire
writeResult(
  'sqlite',
  {
    rows: ROWS,
    rowShape: 'id, path, 30-word text, 1536-byte BLOB (384 float32)',
    ftsTable: 'fts5(text), bm25 rank, LIMIT 10',
    journal: 'WAL, synchronous=NORMAL, one transaction per insert batch',
    bindings,
    processWarnings: warnings,
  },
  `-node${process.versions.node}`,
);
