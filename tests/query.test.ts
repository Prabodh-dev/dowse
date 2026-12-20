import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { buildFtsQuery } from '../src/search/query.js';

describe('buildFtsQuery', () => {
  const table: [string, string | null][] = [
    ['hello', '"hello"'],
    ['hello world', '"hello" "world"'],
    ['  spaced   out  ', '"spaced" "out"'],
    ['"exact phrase" other', '"exact phrase" "other"'],
    ['"unterminated phrase', '"unterminated phrase"'],
    ['conf*', '"conf"*'],
    ['foo-bar', '"foo-bar"'],
    ['key:value', '"key:value"'],
    ['(a OR b)', '"(a" "OR" "b)"'],
    ['NOT AND OR NEAR', '"NOT" "AND" "OR" "NEAR"'],
    ['^start', '"^start"'],
    ['C++', '"C++"'],
    ['say "hi" there', '"say" "hi" "there"'],
    ['', null],
    ['   ', null],
    ['---', null],
    ['* * *', null],
    ['""', null],
    ['"   "', null],
    ['()', null],
    ["it's", `"it's"`],
    ['naïve café', '"naïve" "café"'],
    ['日本語 検索', '"日本語" "検索"'],
    ['tab\tseparated\nlines', '"tab" "separated" "lines"'],
    ['nul\u0000byte', '"nul" "byte"'],
  ];

  it.each(table)('%j -> %j', (input, expected) => {
    expect(buildFtsQuery(input)).toBe(expected);
  });

  it('limits the number of terms and the input length', () => {
    const many = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
    expect((buildFtsQuery(many) ?? '').split(' ').length).toBeLessThanOrEqual(32);
    expect(buildFtsQuery('a'.repeat(100_000))?.length).toBeLessThan(2000);
  });

  it('is accepted by a real FTS5 table for every nasty input', () => {
    const db = new Database(':memory:');
    db.exec(
      "CREATE VIRTUAL TABLE t USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');" +
        "INSERT INTO t (text) VALUES ('hello world foo-bar key value configuration'), ('naive cafe');",
    );
    const nasty = [
      ...table.map(([input]) => input),
      'a AND (b',
      '"',
      '""""',
      "'; DROP TABLE t; --",
      'NEAR(a b, 2)',
      'col:term',
      '-term',
      '+term',
      'a OR',
      '{col}: x',
      '\\',
      'x*y*',
      '*',
    ];
    for (const input of nasty) {
      const q = buildFtsQuery(input);
      if (q === null) continue;
      expect(() => db.prepare('SELECT rowid FROM t WHERE t MATCH ?').all(q), input).not.toThrow();
    }
    db.close();
  });

  it('finds words, phrases, prefixes and folds accents', () => {
    const db = new Database(':memory:');
    db.exec(
      "CREATE VIRTUAL TABLE t USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');" +
        "INSERT INTO t (text) VALUES ('The configuration of foo-bar'), ('naive cafe');",
    );
    const find = (input: string): number =>
      db.prepare('SELECT rowid FROM t WHERE t MATCH ?').all(buildFtsQuery(input)).length;
    expect(find('configuration')).toBe(1);
    expect(find('conf*')).toBe(1);
    expect(find('config')).toBe(0);
    expect(find('"foo bar"')).toBe(1);
    expect(find('foo-bar')).toBe(1);
    expect(find('naïve café')).toBe(1);
    expect(find('configuration cafe')).toBe(0); // AND
    db.close();
  });
});
