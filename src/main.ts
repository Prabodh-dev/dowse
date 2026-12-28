import { CliError, UsageError } from './errors.js';
import type { Context } from './context.js';
import { runForget } from './commands/forget.js';
import { runIndex } from './commands/index.js';
import { runModel } from './commands/model.js';
import { runSearch } from './commands/search.js';
import { runStatus } from './commands/status.js';
import { runWatch } from './commands/watch.js';
import { readPackage } from './pkg.js';
import { runCompletion } from './commands/completion.js';
import { runDoctor } from './commands/doctor.js';
import { commandHelp, topLevelHelp } from './cli/help.js';
import { COMMAND_WORDS, findCommand } from './cli/spec.js';
import { closest } from './cli/suggest.js';

const HELP_FLAGS = new Set(['--help', '-h']);

/** Removes --no-color wherever it stands (but not after a bare --, which is query text). */
function takeNoColor(argv: readonly string[]): { args: string[]; noColor: boolean } {
  const stop = argv.indexOf('--');
  const end = stop === -1 ? argv.length : stop;
  const args = argv.filter((a, i) => !(i < end && a === '--no-color'));
  return { args, noColor: args.length !== argv.length };
}

function showHelp(words: readonly string[], ctx: Context): number {
  const spec = findCommand(words);
  if (!spec) {
    ctx.stdout.write(topLevelHelp());
    return 0;
  }
  ctx.stdout.write(commandHelp(spec));
  if (words[0] === 'model' && words[1] !== 'download' && words[1] !== 'status') {
    const other = findCommand(['model', 'status']);
    if (other) ctx.stdout.write(`\n${commandHelp(other)}`);
  }
  return 0;
}

export async function run(argv: readonly string[], context: Context): Promise<number> {
  const { args, noColor } = takeNoColor(argv);
  const ctx: Context = noColor ? { ...context, noColor: true } : context;
  const [command, ...rest] = args;
  try {
    if (command === undefined || command === '--help' || command === '-h') {
      ctx.stdout.write(topLevelHelp());
      return 0;
    }
    if (command === 'help')
      return showHelp(
        rest.filter((w) => !w.startsWith('-')),
        ctx,
      );
    if (command !== '--version' && command !== '-v' && rest.some((a) => HELP_FLAGS.has(a))) {
      if (COMMAND_WORDS.includes(command)) {
        return showHelp([command, ...rest.filter((w) => !w.startsWith('-'))], ctx);
      }
    }
    switch (command) {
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
      case 'doctor':
        return await runDoctor(rest, ctx);
      case 'completion':
        return await runCompletion(rest, ctx);
      default: {
        const near = closest(command, [...COMMAND_WORDS, 'help']);
        throw new UsageError(
          `unknown command '${command}'.${near ? ` Did you mean '${near}'?` : ''} Run 'dowse --help' for the list.`,
        );
      }
    }
  } catch (error) {
    if (error instanceof UsageError && command && COMMAND_WORDS.includes(command)) {
      if (!/usage:/i.test(error.message)) {
        error.message = `${error.message} (see: dowse ${command} --help)`;
      }
    }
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
