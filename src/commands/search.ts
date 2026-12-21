import { existsSync } from 'node:fs';
import path from 'node:path';
import { UsageError } from '../errors.js';
import { resolveRoot } from '../indexer.js';
import { buildFtsQuery } from '../search/query.js';
import { openStore } from '../store/index.js';
import type { SearchHit } from '../store/types.js';
import type { Context } from '../context.js';
import { notInstalledMessage } from '../embed/provider.js';
import { semanticSearch } from '../search/semantic.js';
import { CliError } from '../errors.js';
import { dbPathFor, parse, printable, providerFor } from './shared.js';

export const SEARCH_USAGE =
  'dowse search [--mode keyword|semantic] [--limit N] [--json] [--path <folder>] <query>';
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 1000;

/**
 * Prepares a snippet for the terminal: control characters become spaces (so file contents cannot
 * move the cursor or change colours), whitespace is collapsed, and the match markers become
 * [brackets], or bold when printing to a terminal.
 */
function formatSnippet(raw: string, color: boolean): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000\u0003-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const open = color ? '\u001b[1m' : '[';
  const close = color ? '\u001b[0m' : ']';
  return cleaned.replaceAll('\u0001', open).replaceAll('\u0002', close);
}

export function jsonHit(hit: SearchHit, rank: number): Record<string, unknown> {
  return {
    rank,
    path: hit.relPath,
    root: hit.rootPath,
    absolutePath: hit.absPath,
    startLine: hit.startLine,
    endLine: hit.endLine,
    score: Number(hit.score.toFixed(4)),
    snippet: formatSnippet(hit.snippet, false),
  };
}

interface Shown {
  rootPath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
}

const SNIPPET_CHARS = 200;
const NO_MODEL_MESSAGE =
  'no embedding model is installed, so semantic search is not available. Run: dowse model download';

/** The start of a chunk, used as the snippet of a semantic hit (there are no matched words). */
function chunkSnippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS).trimEnd()}…` : flat;
}

function printHits(hits: readonly Shown[], relative: boolean, ctx: Context): void {
  const width = String(hits.length).length;
  hits.forEach((hit, index) => {
    const shown = printable(relative ? hit.relPath : hit.absPath);
    const lines =
      hit.startLine === hit.endLine ? `${hit.startLine}` : `${hit.startLine}-${hit.endLine}`;
    ctx.stdout.write(
      `${String(index + 1).padStart(width)}. ${shown}:${lines}  (score ${hit.score.toFixed(2)})\n`,
    );
    ctx.stdout.write(`${' '.repeat(width + 2)}${formatSnippet(hit.snippet, ctx.stdoutIsTTY)}\n`);
  });
}

async function runSemantic(
  ctx: Context,
  queryText: string,
  limit: number,
  pathPrefix: string | undefined,
  json: boolean,
): Promise<number> {
  const provider = providerFor(ctx);
  const noModelInstalled = !provider.isInstalled('minilm') && !provider.isInstalled('bge-small');
  // Without a database there is nothing to open. Do not create one just to say so.
  if (!existsSync(dbPathFor(ctx))) {
    if (noModelInstalled) throw new CliError(NO_MODEL_MESSAGE);
    if (json) ctx.stdout.write('[]\n');
    else
      ctx.stdout.write(`No results. Nothing is indexed yet; run 'dowse index <folder>' first.\n`);
    return 0;
  }
  const store = await openStore(dbPathFor(ctx));
  try {
    const stats = store.stats();
    const model = stats.indexModel;
    if (!model) {
      if (noModelInstalled) throw new CliError(NO_MODEL_MESSAGE);
      if (stats.roots === 0) {
        if (json) ctx.stdout.write('[]\n');
        else
          ctx.stdout.write(
            `No results. Nothing is indexed yet; run 'dowse index <folder>' first.\n`,
          );
        return 0;
      }
      throw new CliError(
        "the index has no embeddings yet. Run 'dowse index <folder>' with a model installed.",
      );
    }
    if (!provider.isInstalled(model.modelId)) {
      throw new CliError(notInstalledMessage(model.modelId));
    }
    if (stats.embedded === 0) {
      if (stats.chunks === 0) {
        if (json) ctx.stdout.write('[]\n');
        else
          ctx.stdout.write(
            `No results. Nothing is indexed yet; run 'dowse index <folder>' first.\n`,
          );
        return 0;
      }
      throw new CliError("the index has no embeddings yet. Run 'dowse index <folder>'.");
    }
    const embedder = await provider.open(model.modelId, { workers: 0 });
    let hits;
    try {
      hits = await semanticSearch(store, embedder, queryText, {
        limit,
        pathPrefix,
      });
    } finally {
      await embedder.close();
    }
    if (stats.missing > 0) {
      ctx.stderr.write(
        `note: ${stats.missing} of ${stats.chunks} chunks have no embedding yet and are not searched. ` +
          "Run 'dowse index <folder>' to finish.\n",
      );
    }
    const shown: Shown[] = hits.map((h) => ({ ...h, snippet: chunkSnippet(h.text) }));
    if (json) {
      ctx.stdout.write(
        `${JSON.stringify(
          shown.map((h, i) => ({
            ...jsonShown(h, i + 1),
            mode: 'semantic',
            model: model.modelId,
          })),
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    ctx.stdout.write(`Semantic search (model ${model.modelId}, ${stats.embedded} chunks)\n`);
    if (shown.length === 0) {
      ctx.stdout.write(`No results for: ${printable(queryText)}\n`);
      return 0;
    }
    printHits(shown, store.listRoots().length === 1, ctx);
    return 0;
  } finally {
    store.close();
  }
}

function jsonShown(hit: Shown, rank: number): Record<string, unknown> {
  return {
    rank,
    path: hit.relPath,
    root: hit.rootPath,
    absolutePath: hit.absPath,
    startLine: hit.startLine,
    endLine: hit.endLine,
    score: Number(hit.score.toFixed(4)),
    snippet: formatSnippet(hit.snippet, false),
  };
}

export async function runSearch(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: {
      limit: { type: 'string', short: 'n' },
      json: { type: 'boolean' },
      path: { type: 'string' },
      mode: { type: 'string' },
    },
  });
  const mode = values.mode ?? 'keyword';
  if (mode !== 'keyword' && mode !== 'semantic') {
    throw new UsageError("--mode must be 'keyword' or 'semantic'");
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
  const ftsQuery = buildFtsQuery(queryText);
  if (ftsQuery === null) {
    throw new UsageError('the query has no searchable words (letters or digits)');
  }

  let pathPrefix: string | undefined;
  if (typeof values.path === 'string') {
    const folder = await resolveRoot(values.path, ctx.cwd);
    pathPrefix = folder.endsWith(path.sep) ? folder : folder + path.sep;
  }

  if (mode === 'semantic') {
    return runSemantic(ctx, queryText, limit, pathPrefix, values.json === true);
  }

  const store = await openStore(dbPathFor(ctx));
  try {
    const hits = store.search(ftsQuery, {
      limit,
      ...(pathPrefix !== undefined ? { pathPrefix } : {}),
    });
    if (values.json === true) {
      ctx.stdout.write(
        `${JSON.stringify(
          hits.map((h, i) => jsonHit(h, i + 1)),
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    if (hits.length === 0) {
      const roots = store.listRoots().length;
      ctx.stdout.write(
        roots === 0
          ? `No results. Nothing is indexed yet; run 'dowse index <folder>' first.\n`
          : `No results for: ${printable(queryText)}\n`,
      );
      return 0;
    }
    // With a single indexed folder, show paths relative to it; otherwise the full path.
    const relative = store.listRoots().length === 1;
    printHits(hits, relative, ctx);
    return 0;
  } finally {
    store.close();
  }
}
