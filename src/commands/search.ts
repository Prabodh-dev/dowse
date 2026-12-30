import { existsSync } from 'node:fs';
import path from 'node:path';
import { CliError, UsageError } from '../errors.js';
import { resolveRoot } from '../indexer.js';
import { buildFtsQuery } from '../search/query.js';
import { openStore } from '../store/index.js';
import type { Store, StoreStats } from '../store/types.js';
import type { Context } from '../context.js';
import { notInstalledMessage } from '../embed/provider.js';
import type { Embedder } from '../embed/types.js';
import { SemanticSearcher, type VectorCacheOptions } from '../search/semantic.js';
import { collect, groupByFile } from '../search/group.js';
import { HYBRID, hybridChunks } from '../search/hybrid.js';
import { keywordChunks } from '../search/keyword.js';
import { useColor } from '../cli/color.js';
import { locationJson, locationSuffix } from '../search/location.js';
import { DEFAULT_SEARCH_MODE } from '../search/mode.js';
import { formatSnippet } from '../search/snippet.js';
import { SEARCH_MODES, type ResultChunk, type SearchMode } from '../search/types.js';
import {
  dbPathFor,
  parse,
  printable,
  providerFor,
  vectorCacheOn,
  vectorCachePathFor,
} from './shared.js';

export const SEARCH_USAGE =
  'dowse search [--mode keyword|semantic|hybrid] [--chunks] [--limit N] [--json] [--path <folder>] <query>';
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 1000;
const NO_MODEL_MESSAGE =
  'no embedding model is installed, so semantic search is not available. Run: dowse model download';
const NOTHING_INDEXED = `No results. Nothing is indexed yet; run 'dowse index <folder>' first.\n`;

interface Outcome {
  /** The mode that was really used (hybrid becomes keyword when it cannot run). */
  mode: SearchMode;
  chunks: ResultChunk[];
  model?: string;
  /** The line printed before the results in a terminal, if the mode has one. */
  header?: string;
  /** True when the index holds no passages at all. */
  empty?: boolean;
}

function jsonResult(chunk: ResultChunk, rank: number, outcome: Outcome): Record<string, unknown> {
  const digits = outcome.mode === 'hybrid' ? 6 : 4;
  return {
    rank,
    path: chunk.relPath,
    root: chunk.rootPath,
    absolutePath: chunk.absPath,
    ...locationJson(chunk.location),
    score: Number(chunk.score.toFixed(digits)),
    snippet: formatSnippet(chunk.snippet, false),
    mode: outcome.mode,
    ...(outcome.model !== undefined ? { model: outcome.model } : {}),
    ...(outcome.mode === 'hybrid' && chunk.ranks ? { ranks: chunk.ranks } : {}),
  };
}

function printHits(outcome: Outcome, relative: boolean, ctx: Context): void {
  const hits = outcome.chunks;
  const width = String(hits.length).length;
  const digits = outcome.mode === 'hybrid' ? 4 : 2;
  hits.forEach((hit, index) => {
    const shown = printable(relative ? hit.relPath : hit.absPath);
    let found = '';
    if (hit.ranks) {
      const parts = [
        hit.ranks.keyword !== null ? `keyword #${hit.ranks.keyword}` : null,
        hit.ranks.semantic !== null ? `semantic #${hit.ranks.semantic}` : null,
      ].filter((p) => p !== null);
      found = `; ${parts.join(', ')}`;
    }
    ctx.stdout.write(
      `${String(index + 1).padStart(width)}. ${shown}${locationSuffix(hit.location)}  (score ${hit.score.toFixed(digits)}${found})\n`,
    );
    ctx.stdout.write(`${' '.repeat(width + 2)}${formatSnippet(hit.snippet, useColor(ctx))}\n`);
  });
}

type Readiness =
  | { ready: true; modelId: string; stats: StoreStats }
  | {
      ready: false;
      reason: 'noModel' | 'noEmbeddings' | 'modelMissing' | 'empty';
      message: string;
    };

/** Whether the index can answer a semantic query, and if not, why. Nothing is thrown. */
function semanticReadiness(ctx: Context, store: Store | null): Readiness {
  const provider = providerFor(ctx);
  const noModelInstalled = !provider.isInstalled('minilm') && !provider.isInstalled('bge-small');
  if (store === null) {
    if (noModelInstalled) return { ready: false, reason: 'noModel', message: NO_MODEL_MESSAGE };
    return { ready: false, reason: 'empty', message: '' };
  }
  const stats = store.stats();
  const model = stats.indexModel;
  if (!model) {
    if (noModelInstalled) return { ready: false, reason: 'noModel', message: NO_MODEL_MESSAGE };
    if (stats.roots === 0) return { ready: false, reason: 'empty', message: '' };
    return {
      ready: false,
      reason: 'noEmbeddings',
      message:
        "the index has no embeddings yet. Run 'dowse index <folder>' with a model installed.",
    };
  }
  if (!provider.isInstalled(model.modelId)) {
    return { ready: false, reason: 'modelMissing', message: notInstalledMessage(model.modelId) };
  }
  if (stats.embedded === 0) {
    if (stats.chunks === 0) return { ready: false, reason: 'empty', message: '' };
    return {
      ready: false,
      reason: 'noEmbeddings',
      message: "the index has no embeddings yet. Run 'dowse index <folder>'.",
    };
  }
  return { ready: true, modelId: model.modelId, stats };
}

async function withEmbedder<T>(
  ctx: Context,
  modelId: string,
  use: (embedder: Embedder) => Promise<T>,
): Promise<T> {
  const embedder = await providerFor(ctx).open(modelId, { workers: 0 });
  try {
    return await use(embedder);
  } finally {
    await embedder.close();
  }
}

/** The one line printed when --mode hybrid has to run as a keyword search. */
function fellBack(reason: string): string {
  return `note: searching by keyword only (${reason.replace(/\.$/, '')})\n`;
}

function noteMissing(ctx: Context, stats: StoreStats): void {
  if (stats.missing > 0) {
    ctx.stderr.write(
      `note: ${stats.missing} of ${stats.chunks} chunks have no embedding yet and are not searched. ` +
        "Run 'dowse index <folder>' to finish.\n",
    );
  }
}

interface Request {
  queryText: string;
  limit: number;
  grouped: boolean;
  pathPrefix: string | undefined;
}

function keywordOutcome(store: Store, req: Request): Outcome {
  const chunks = collect(
    (depth) =>
      keywordChunks(store, req.queryText, {
        words: 'all',
        depth,
        pathPrefix: req.pathPrefix,
      }),
    req.limit,
    req.grouped,
  );
  return { mode: 'keyword', chunks };
}

function cacheOptions(ctx: Context): VectorCacheOptions | undefined {
  if (!vectorCacheOn(ctx)) return undefined;
  const debug = (ctx.env['DOWSE_DEBUG'] ?? '') !== '';
  return {
    file: vectorCachePathFor(ctx),
    ...(debug ? { debug: (line: string) => ctx.stderr.write(`${line}\n`) } : {}),
  };
}

async function semanticOutcome(
  ctx: Context,
  store: Store,
  req: Request,
  ready: Extract<Readiness, { ready: true }>,
): Promise<Outcome> {
  const chunks = await withEmbedder(ctx, ready.modelId, async (embedder) => {
    const searcher = await SemanticSearcher.open(
      store,
      embedder,
      req.queryText,
      req.pathPrefix,
      cacheOptions(ctx),
    );
    return collect((depth) => searcher.chunks(depth), req.limit, req.grouped);
  });
  noteMissing(ctx, ready.stats);
  return {
    mode: 'semantic',
    chunks,
    model: ready.modelId,
    header: `Semantic search (model ${ready.modelId}, ${ready.stats.embedded} chunks)\n`,
  };
}

async function hybridOutcome(
  ctx: Context,
  store: Store,
  req: Request,
  ready: Extract<Readiness, { ready: true }>,
): Promise<Outcome> {
  const depth = Math.max(HYBRID.depth, req.limit * 5);
  const chunks = await withEmbedder(ctx, ready.modelId, async (embedder) => {
    const searcher = await SemanticSearcher.open(
      store,
      embedder,
      req.queryText,
      req.pathPrefix,
      cacheOptions(ctx),
    );
    return hybridChunks(store, searcher, req.queryText, { depth, pathPrefix: req.pathPrefix });
  });
  noteMissing(ctx, ready.stats);
  return {
    mode: 'hybrid',
    chunks: (req.grouped ? groupByFile(chunks) : chunks).slice(0, req.limit),
    model: ready.modelId,
    header: `Hybrid search (keyword and meaning, model ${ready.modelId}, ${ready.stats.embedded} chunks)\n`,
  };
}

function emit(
  outcome: Outcome,
  store: Store,
  queryText: string,
  json: boolean,
  ctx: Context,
): void {
  if (json) {
    ctx.stdout.write(
      `${JSON.stringify(
        outcome.chunks.map((c, i) => jsonResult(c, i + 1, outcome)),
        null,
        2,
      )}\n`,
    );
    return;
  }
  if (outcome.chunks.length === 0) {
    ctx.stdout.write(
      store.listRoots().length === 0 && outcome.mode !== 'semantic'
        ? NOTHING_INDEXED
        : `No results for: ${printable(queryText)}\n`,
    );
    return;
  }
  if (outcome.header) ctx.stdout.write(outcome.header);
  // With a single indexed folder, show paths relative to it; otherwise the full path.
  printHits(outcome, store.listRoots().length === 1, ctx);
}

export async function runSearch(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: {
      limit: { type: 'string', short: 'n' },
      json: { type: 'boolean' },
      path: { type: 'string' },
      mode: { type: 'string' },
      chunks: { type: 'boolean' },
    },
  });
  const requested = values.mode;
  if (requested !== undefined && !(SEARCH_MODES as readonly string[]).includes(requested)) {
    throw new UsageError("--mode must be 'keyword', 'semantic' or 'hybrid'");
  }
  if (positionals.length === 0) throw new UsageError(`usage: ${SEARCH_USAGE}`);

  let limit = DEFAULT_LIMIT;
  if (typeof values.limit === 'string') {
    limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new UsageError(`--limit must be a whole number from 1 to ${MAX_LIMIT}`);
    }
  }
  const queryText = positionals.join(' ');
  if (buildFtsQuery(queryText) === null) {
    throw new UsageError('the query has no searchable words (letters or digits)');
  }

  let pathPrefix: string | undefined;
  if (typeof values.path === 'string') {
    const folder = await resolveRoot(values.path, ctx.cwd);
    pathPrefix = folder.endsWith(path.sep) ? folder : folder + path.sep;
  }
  const mode = (requested as SearchMode | undefined) ?? DEFAULT_SEARCH_MODE;
  const explicit = requested !== undefined;
  const req: Request = { queryText, limit, grouped: values.chunks !== true, pathPrefix };
  const json = values.json === true;

  // Semantic search without a database has nothing to open. Do not create one just to say so.
  if (!existsSync(dbPathFor(ctx)) && mode !== 'keyword') {
    const ready = semanticReadiness(ctx, null);
    if (mode === 'semantic') {
      if (!ready.ready && ready.reason === 'noModel') throw new CliError(ready.message);
      if (json) ctx.stdout.write('[]\n');
      else ctx.stdout.write(NOTHING_INDEXED);
      return 0;
    }
    if (!ready.ready && ready.reason === 'noModel' && explicit) {
      ctx.stderr.write(fellBack(ready.message));
    }
    // Hybrid with nothing indexed is a keyword search with nothing to find.
    if (json) ctx.stdout.write('[]\n');
    else ctx.stdout.write(NOTHING_INDEXED);
    return 0;
  }

  const store = await openStore(dbPathFor(ctx));
  try {
    let outcome: Outcome;
    if (mode === 'keyword') {
      outcome = keywordOutcome(store, req);
    } else {
      const ready = semanticReadiness(ctx, store);
      if (mode === 'semantic') {
        if (!ready.ready) {
          if (ready.reason === 'empty') {
            if (json) ctx.stdout.write('[]\n');
            else ctx.stdout.write(NOTHING_INDEXED);
            return 0;
          }
          throw new CliError(ready.message);
        }
        outcome = await semanticOutcome(ctx, store, req, ready);
      } else if (ready.ready) {
        outcome = await hybridOutcome(ctx, store, req, ready);
      } else {
        // Hybrid needs the model only to embed the query. Without it the search is by keyword.
        if (explicit && ready.reason !== 'empty') {
          ctx.stderr.write(fellBack(ready.message));
        }
        outcome = keywordOutcome(store, req);
      }
    }
    emit(outcome, store, queryText, json, ctx);
    return 0;
  } finally {
    store.close();
  }
}
