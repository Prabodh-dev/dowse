import type { Context } from '../context.js';
import { UsageError } from '../errors.js';
import { completionScript } from '../cli/completion.js';
import { parse } from './shared.js';

export function runCompletion(args: string[], ctx: Context): Promise<number> {
  const { positionals } = parse(args, { options: {} });
  if (positionals.length !== 1) {
    throw new UsageError('usage: dowse completion <bash|zsh|fish|powershell>');
  }
  ctx.stdout.write(completionScript(positionals[0] as string));
  return Promise.resolve(0);
}
