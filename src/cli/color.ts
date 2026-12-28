import type { Context } from '../context.js';

/**
 * Colour only when the output is a terminal, NO_COLOR is not set (to anything but nothing), and
 * the user did not pass --no-color. See https://no-color.org.
 */
export function useColor(ctx: Context): boolean {
  if (!ctx.stdoutIsTTY) return false;
  if ((ctx.env['NO_COLOR'] ?? '') !== '') return false;
  if (ctx.noColor === true) return false;
  return ctx.env['TERM'] !== 'dumb';
}
