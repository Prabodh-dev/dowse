import path from 'node:path';
import { UsageError } from '../errors.js';
import { resolveRoot } from '../indexer.js';
import { buildFtsQuery } from '../search/query.js';
import { openStore } from '../store/index.js';
import type { SearchHit } from '../store/types.js';
import type { Context } from '../context.js';
import { dbPathFor, parse, printable } from './shared.js';

export const SEARCH_USAGE = 'dowse search [--limit N] [--json] [--path <folder>] <query>';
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

export async function runSearch(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: {
      limit: { type: 'string', short: 'n' },
      json: { type: 'boolean' },
      path: { type: 'string' },
    },
  });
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
    return 0;
  } finally {
    store.close();
  }
}
