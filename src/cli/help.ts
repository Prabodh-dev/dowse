import { COMMANDS, type CommandSpec } from './spec.js';

export function topLevelHelp(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length)) + 2;
  const lines = [
    'dowse - local-first, offline search for your own files',
    '',
    'Usage: dowse <command> [options]',
    '',
    'Commands:',
    ...COMMANDS.map((c) => `  ${c.name.padEnd(width)}${c.summary}`),
    '',
    'Run `dowse <command> --help` for the options and examples of one command.',
    '',
    'Everything stays on this computer. Only `dowse model download` uses the network.',
    'Set DOWSE_HOME to keep the data somewhere else.',
    'Exit codes: 0 success, 1 failure, 2 wrong command line.',
    '',
    '  dowse --version      Print the version',
    '  dowse --help         Print this message',
    '',
  ];
  return lines.join('\n');
}

export function commandHelp(spec: CommandSpec): string {
  const lines = [spec.summary, '', `Usage: ${spec.usage}`];
  if (spec.args && spec.args.length > 0) {
    lines.push('', 'Arguments:');
    const width = Math.max(...spec.args.map((a) => a.name.length)) + 2;
    for (const a of spec.args) lines.push(`  ${a.name.padEnd(width)}${a.description}`);
  }
  if (spec.options.length > 0) {
    lines.push('', 'Options:');
    for (const o of spec.options) {
      lines.push(`  ${o.value ? `${o.flag} ${o.value}` : o.flag}`);
      lines.push(`      ${o.description}${o.default ? ` (default: ${o.default})` : ''}`);
    }
  }
  lines.push('', 'Examples:', ...spec.examples.map((e) => `  ${e}`), '');
  return lines.join('\n');
}
