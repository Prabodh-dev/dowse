import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'documents');

export const fixture = (name: string): Buffer => readFileSync(path.join(FIXTURES, name));

/** A word is a run of letters or digits, in lower case. The same split as scripts/documents/compare.mjs. */
export const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export interface Expected {
  noText: boolean;
  required: string[];
  phrases: string[][];
  forbidden: string[];
}

export function readExpected(name: string): Expected {
  const text = readFileSync(path.join(FIXTURES, `${name}.expected.txt`), 'utf8');
  const field = (key: string): string => {
    const line = text.split('\n').find((l) => l.startsWith(`${key}:`));
    return line ? line.slice(key.length + 1).trim() : '';
  };
  return {
    noText: field('notext') === 'yes',
    required: words(field('required')),
    phrases: field('phrases')
      .split('|')
      .map((p) => words(p))
      .filter((p) => p.length > 0),
    forbidden: words(field('forbidden')),
  };
}

/** What is missing from `text` and which forbidden words it holds. */
export function check(
  text: string,
  expected: Expected,
): { missing: string[]; forbidden: string[] } {
  const tokens = words(text);
  const set = new Set(tokens);
  const joined = ` ${tokens.join(' ')} `;
  const missing = [
    ...expected.required.filter((w) => !set.has(w)),
    ...expected.phrases.map((p) => p.join(' ')).filter((p) => !joined.includes(` ${p} `)),
  ];
  return { missing, forbidden: expected.forbidden.filter((w) => set.has(w)) };
}

export function documentFixtures(extension: string): string[] {
  return readdirSync(FIXTURES)
    .filter((n) => n.endsWith(extension))
    .sort();
}
