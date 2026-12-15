#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const USAGE = `dowse - local-first, offline semantic search for your own files

Usage:
  dowse --version    Print the version
  dowse --help       Print this message

dowse is at a very early stage. There are no other commands yet.
`;

function readVersion(): string {
  const url = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(url, 'utf8')) as { version: string };
  return pkg.version;
}

function main(argv: readonly string[]): number {
  const args = argv.slice(2);
  const first = args[0];

  if (first === undefined || first === '--help' || first === '-h') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (first === '--version' || first === '-v') {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }
  process.stderr.write(`dowse: unknown argument '${first}'\n\n${USAGE}`);
  return 2;
}

process.exitCode = main(process.argv);
