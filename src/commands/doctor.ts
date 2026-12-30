import { accessSync, constants, existsSync, statSync, statfsSync } from 'node:fs';
import { UsageError } from '../errors.js';
import { checkNodeVersion } from '../nodeVersion.js';
import { readPackage } from '../pkg.js';
import {
  providerFor,
  dbPathFor,
  homeFor,
  formatBytes,
  parse,
  vectorCacheOn,
  vectorCachePathFor,
} from './shared.js';
import { MODEL_KEYS, MODELS } from '../model/manifest.js';
import { findInstalled } from '../model/installed.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import type { IndexModel, Store } from '../store/types.js';
import { SAMPLE_WORD, sampleDocx, samplePdf } from '../extract/sample.js';
import { lockPath, processIsAlive, readLock } from '../watch/lock.js';
import { stamp } from '../watch/watcher.js';

/** ok: nothing to do. info: worth knowing, nothing to fix. problem: something needs attention. */
export type CheckStatus = 'ok' | 'info' | 'problem';

export interface Check {
  id: string;
  status: CheckStatus;
  message: string;
  /** What to do, for a problem (and sometimes for information). */
  fix?: string;
}

const MIN_FREE_BYTES = 200 * 1024 ** 2;

const ok = (id: string, message: string): Check => ({ id, status: 'ok', message });
const info = (id: string, message: string, fix?: string): Check => ({
  id,
  status: 'info',
  message,
  ...(fix ? { fix } : {}),
});
const problem = (id: string, message: string, fix: string): Check => ({
  id,
  status: 'problem',
  message,
  fix,
});

function nodeCheck(): Check {
  const range = readPackage().engines.node;
  const found = checkNodeVersion(process.versions.node, range);
  return found.ok
    ? ok('node', `Node.js ${process.versions.node} (dowse needs ${range})`)
    : problem(
        'node',
        `Node.js ${process.versions.node} is too old (dowse needs ${range})`,
        'install a newer Node.js from https://nodejs.org',
      );
}

function folderChecks(ctx: Context): Check[] {
  const home = homeFor(ctx);
  if (!existsSync(home)) {
    return [
      info(
        'data-folder',
        `${home} does not exist yet`,
        'it is created by dowse index or dowse model download',
      ),
    ];
  }
  const checks: Check[] = [];
  try {
    if (!statSync(home).isDirectory()) throw new Error('not a folder');
    accessSync(home, constants.R_OK | constants.W_OK);
    checks.push(ok('data-folder', `${home} exists and can be written`));
  } catch {
    return [
      problem(
        'data-folder',
        `${home} cannot be read and written`,
        'check its permissions, or set DOWSE_HOME to a folder you own',
      ),
    ];
  }
  if (ctx.platform !== 'win32') {
    const mode = statSync(home).mode & 0o777;
    if ((mode & 0o022) !== 0) {
      checks.push(
        problem(
          'data-permissions',
          `${home} can be changed by other users (mode ${mode.toString(8)})`,
          `run: chmod go-w ${home}`,
        ),
      );
    } else {
      checks.push(ok('data-permissions', `mode ${mode.toString(8)}; other users cannot change it`));
    }
  }
  return checks;
}

function diskCheck(ctx: Context): Check | undefined {
  const home = homeFor(ctx);
  if (!existsSync(home)) return undefined;
  try {
    const fs = statfsSync(home);
    const free = fs.bavail * fs.bsize;
    return free < MIN_FREE_BYTES
      ? problem(
          'disk',
          `only ${formatBytes(free)} free next to the data folder`,
          'free some disk space; indexing and models need room',
        )
      : ok('disk', `${formatBytes(free)} free next to the data folder`);
  } catch {
    return undefined; // not every platform can say; this check is only a courtesy
  }
}

async function databaseChecks(ctx: Context): Promise<Check[]> {
  const dbPath = dbPathFor(ctx);
  if (!existsSync(dbPath)) {
    return [info('database', 'there is no index yet', 'run: dowse index <folder>')];
  }
  const checks: Check[] = [];
  let store;
  try {
    store = await openStore(dbPath);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return [
      problem(
        'database',
        `the index cannot be opened (${reason})`,
        `move ${dbPath} away and index your folders again; nothing else is lost`,
      ),
    ];
  }
  try {
    const stats = store.stats();
    checks.push(
      ok(
        'database',
        `opens fine, schema version ${stats.schemaVersion}, ${stats.files} files, ${stats.chunks} chunks`,
      ),
    );
    const integrity = store.quickCheck();
    checks.push(
      integrity === 'ok'
        ? ok('integrity', 'SQLite quick check passed')
        : problem(
            'integrity',
            `SQLite quick check found damage (${integrity})`,
            `move ${dbPath} away and index your folders again`,
          ),
    );
    checks.push(...modelChecks(ctx, stats.indexModel?.modelId ?? null));
    if (stats.chunks === 0) {
      checks.push(info('vectors', 'there are no passages to embed yet'));
    } else if (stats.missing === 0) {
      checks.push(ok('vectors', `all ${stats.chunks} passages are embedded`));
    } else if (stats.indexModel === null) {
      checks.push(
        info(
          'vectors',
          `${stats.missing} of ${stats.chunks} passages have no embedding yet`,
          'run: dowse index <folder> after downloading a model',
        ),
      );
    } else {
      checks.push(
        problem(
          'vectors',
          `${stats.embedded} passages are embedded and ${stats.missing} are missing`,
          'run: dowse index <folder> to make the missing ones',
        ),
      );
    }
    if (stats.indexModel !== null) {
      checks.push(await cacheCheck(ctx, store, stats.indexModel));
    }
  } finally {
    store.close();
  }
  return checks;
}

/** Looks at the vector cache file and changes nothing. */
async function cacheCheck(ctx: Context, store: Store, model: IndexModel): Promise<Check> {
  if (!vectorCacheOn(ctx))
    return info('vector-cache', 'the vector cache is turned off (DOWSE_VECTOR_CACHE=off)');
  const { inspectCache } = await import('../vector/cache.js');
  const status = inspectCache(store, model, vectorCachePathFor(ctx));
  if (!status.exists) {
    return info(
      'vector-cache',
      'no vector cache file yet; searches read the vectors from the database',
      'run: dowse index <folder> to write it',
    );
  }
  const size = formatBytes(status.bytes);
  return status.current
    ? ok('vector-cache', `vector cache file ${size}, current`)
    : info(
        'vector-cache',
        `vector cache file ${size}, stale (${status.reason ?? 'out of date'}); searches ignore it and read the database`,
        'run: dowse index <folder> to write a new one',
      );
}

function modelChecks(ctx: Context, usedId: string | null): Check[] {
  const home = homeFor(ctx);
  const provider = providerFor(ctx);
  const installed = MODEL_KEYS.filter((key) =>
    ctx.embedders ? provider.isInstalled(key) : findInstalled(home, MODELS[key]) !== undefined,
  );
  if (usedId !== null && !provider.isInstalled(usedId)) {
    return [
      problem(
        'model',
        `the index was embedded with '${usedId}', which is not installed${installed.length > 0 ? ` (installed: ${installed.join(', ')})` : ''}`,
        `run: dowse model download --model ${usedId}`,
      ),
    ];
  }
  if (installed.length === 0) {
    return [
      info(
        'model',
        'no embedding model is installed, so only keyword search works',
        'for semantic search run: dowse model download',
      ),
    ];
  }
  if (usedId === null) {
    return [ok('model', `installed: ${installed.join(', ')}; the index has no embeddings yet`)];
  }
  return [ok('model', `installed: ${installed.join(', ')}; the index uses '${usedId}'`)];
}

function watcherCheck(ctx: Context): Check {
  const home = homeFor(ctx);
  const lock = readLock(home);
  if (!lock) {
    return existsSync(lockPath(home))
      ? problem('watcher', 'the watcher lock file cannot be read', `delete ${lockPath(home)}`)
      : ok('watcher', 'no watcher is running');
  }
  return processIsAlive(lock.pid)
    ? info(
        'watcher',
        `running (process ${lock.pid}, since ${stamp(lock.startedAt)}); index and forget wait until it stops`,
      )
    : problem(
        'watcher',
        `a stale lock from process ${lock.pid} is left behind (it is not running)`,
        `nothing is wrong with the index; dowse watch replaces the lock, or delete ${lockPath(home)}`,
      );
}

async function documentCheck(): Promise<Check> {
  const { DocumentExtractor } = await import('../extract/documents.js');
  const extractor = new DocumentExtractor();
  try {
    const kinds: [string, Uint8Array][] = [
      ['sample.pdf', samplePdf()],
      ['sample.docx', await sampleDocx()],
    ];
    for (const [relPath, data] of kinds) {
      const result = await extractor.extract({ relPath, data: Buffer.from(data) });
      const text =
        result.kind === 'document'
          ? result.sections
              .map((s) => s.text)
              .join(' ')
              .toLowerCase()
          : '';
      if (!text.includes(SAMPLE_WORD)) {
        const why = result.kind === 'skip' ? ` (${result.reason})` : '';
        return problem(
          'documents',
          `the ${relPath.endsWith('.pdf') ? 'PDF' : 'Word'} reader did not read its built-in sample${why}`,
          'reinstall dowse (npm install -g dowse); if it persists, report it with DOWSE_DEBUG=1 output',
        );
      }
    }
    return ok('documents', 'the PDF and Word readers load and read a built-in sample');
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return problem(
      'documents',
      `the document readers failed to start (${reason})`,
      'reinstall dowse (npm install -g dowse)',
    );
  } finally {
    await extractor.close();
  }
}

export async function runChecks(ctx: Context): Promise<Check[]> {
  const checks: Check[] = [nodeCheck(), ...folderChecks(ctx)];
  const disk = diskCheck(ctx);
  if (disk) checks.push(disk);
  checks.push(...(await databaseChecks(ctx)));
  checks.push(watcherCheck(ctx), await documentCheck());
  return checks;
}

const TAG: Record<CheckStatus, string> = { ok: 'OK     ', info: 'NOTE   ', problem: 'PROBLEM' };

export async function runDoctor(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, { options: { json: { type: 'boolean' } } });
  if (positionals.length > 0) throw new UsageError('usage: dowse doctor [--json]');
  const checks = await runChecks(ctx);
  const needsAttention = checks.some((c) => c.status === 'problem');
  if (values.json === true) {
    ctx.stdout.write(`${JSON.stringify({ ok: !needsAttention, checks }, null, 2)}\n`);
  } else {
    for (const c of checks) {
      const fix = c.fix ? ` -> ${c.fix}` : '';
      ctx.stdout.write(`${TAG[c.status]} ${c.id}: ${c.message}${fix}\n`);
    }
    ctx.stdout.write(
      needsAttention
        ? 'Something needs attention (see PROBLEM above).\n'
        : 'Everything that matters is fine.\n',
    );
  }
  return needsAttention ? 1 : 0;
}
