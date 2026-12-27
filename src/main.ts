import { CliError, UsageError } from './errors.js';
import type { Context } from './context.js';
import { runForget } from './commands/forget.js';
import { runIndex } from './commands/index.js';
import { runModel } from './commands/model.js';
import { runSearch } from './commands/search.js';
import { runStatus } from './commands/status.js';
import { runWatch } from './commands/watch.js';
import { readPackage } from './pkg.js';

export const USAGE = `dowse - local-first, offline search for your own files

Usage:
  dowse index [--max-file-size <size>] [--no-embed] [--model <name>] <folder>...
                       Read the text files in the folders into the local index, and
                       embed them if an embedding model is installed
  dowse search [--mode keyword|semantic|hybrid] [--chunks] [--limit N] [--json]
               [--path <folder>] <query>
                       Hybrid search (the default) combines keyword and semantic search; it
                       needs a downloaded model and is a keyword search without one. Keyword:
                       every word must match; "in quotes" is a phrase; conf* is a prefix.
                       Semantic search finds text by meaning. One result per file, or every
                       matching passage with --chunks.
  dowse watch [--verbose] [--no-embed] [<folder>...]
                       Keep the index current while it runs (Ctrl+C stops it). Without
                       folders it watches every indexed folder; with folders it indexes
                       them first. Only one watcher runs at a time.
  dowse model download [--model minilm|bge-small] [--yes]
                       Download an embedding model (the only command that uses the network)
  dowse model status   Show which models are installed and which one the index uses
  dowse status         Show what is indexed and where the data lives
  dowse forget <folder>
  dowse forget --all [--yes]
                       Remove a folder (or everything) from the index
  dowse --version      Print the version
  dowse --help         Print this message

Everything stays on this computer. Only 'dowse model download' uses the network. Set DOWSE_HOME to keep the data somewhere else.
Exit codes: 0 success, 1 error, 2 bad usage.
`;

export async function run(argv: readonly string[], ctx: Context): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case undefined:
      case '--help':
      case '-h':
      case 'help':
        ctx.stdout.write(USAGE);
        return 0;
      case '--version':
      case '-v':
        ctx.stdout.write(`${readPackage().version}\n`);
        return 0;
      case 'index':
        return await runIndex(rest, ctx);
      case 'search':
        return await runSearch(rest, ctx);
      case 'status':
        return await runStatus(rest, ctx);
      case 'model':
        return await runModel(rest, ctx);
      case 'forget':
        return await runForget(rest, ctx);
      case 'watch':
        return await runWatch(rest, ctx);
      default:
        throw new UsageError(`unknown command '${command}'. Run 'dowse --help' for usage.`);
    }
  } catch (error) {
    return report(error, ctx);
  }
}

function report(error: unknown, ctx: Context): number {
  const debug = (ctx.env['DOWSE_DEBUG'] ?? '') !== '';
  if (error instanceof UsageError) {
    ctx.stderr.write(`dowse: ${error.message}\n`);
    return 2;
  }
  const message = error instanceof Error ? error.message : String(error);
  const firstLine = error instanceof CliError ? message : message.split('\n')[0];
  ctx.stderr.write(`dowse: ${firstLine}\n`);
  if (debug && error instanceof Error && error.stack) ctx.stderr.write(`${error.stack}\n`);
  return 1;
}
