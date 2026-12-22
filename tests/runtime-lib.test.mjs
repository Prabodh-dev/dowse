// Tests for the two pure JavaScript modules of the runtime prototypes (scripts/runtime/lib).
// The tokenizer tests need the real tokenizer files, which are not committed: they are skipped
// unless DOWSE_HOME (or DOWSE_TOKENIZER_FOLDER) points at an installed model. The Model workflow
// downloads one and runs them.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { l2Normalize, poolBatch } from '../scripts/runtime/lib/pooling.mjs';
import { TextTokenizer } from '../scripts/runtime/lib/tokenize.mjs';

describe('l2Normalize', () => {
  it('scales a 3-4 vector to 0.6 and 0.8', () => {
    const v = l2Normalize(new Float32Array([3, 4]));
    expect(v[0]).toBeCloseTo(0.6, 6);
    expect(v[1]).toBeCloseTo(0.8, 6);
  });

  it('leaves a vector of zeros alone', () => {
    expect(Array.from(l2Normalize(new Float32Array([0, 0, 0])))).toEqual([0, 0, 0]);
  });
});

describe('poolBatch', () => {
  // Two texts, three token rows each, two columns.
  //   text 0: rows (1,2) (3,4) (100,100)   mask 1 1 0  -> mean (2,3)
  //   text 1: rows (0,2) (0,4) (0,6)       mask 1 1 1  -> mean (0,4)
  const hidden = new Float32Array([1, 2, 3, 4, 100, 100, 0, 2, 0, 4, 0, 6]);
  const mask = [1, 1, 0, 1, 1, 1];

  it('averages only the real tokens and normalises (mean)', () => {
    const [a, b] = poolBatch({ hidden, batch: 2, seq: 3, dim: 2, mask }, 'mean');
    const n = Math.hypot(2, 3);
    expect(a[0]).toBeCloseTo(2 / n, 6);
    expect(a[1]).toBeCloseTo(3 / n, 6);
    expect(b[0]).toBeCloseTo(0, 6);
    expect(b[1]).toBeCloseTo(1, 6);
  });

  it('takes the first token row and normalises (cls)', () => {
    const [a, b] = poolBatch({ hidden, batch: 2, seq: 3, dim: 2, mask }, 'cls');
    const n = Math.hypot(1, 2);
    expect(a[0]).toBeCloseTo(1 / n, 6);
    expect(a[1]).toBeCloseTo(2 / n, 6);
    expect(b[0]).toBeCloseTo(0, 6);
    expect(b[1]).toBeCloseTo(1, 6);
  });

  it('accepts a bigint mask, as the model inputs are', () => {
    const [a] = poolBatch(
      { hidden: hidden.subarray(0, 6), batch: 1, seq: 3, dim: 2, mask: [1n, 1n, 0n] },
      'mean',
    );
    expect(a[0]).toBeCloseTo(2 / Math.hypot(2, 3), 6);
  });

  it('gives unit-length vectors', () => {
    for (const v of poolBatch({ hidden, batch: 2, seq: 3, dim: 2, mask }, 'mean')) {
      expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    }
  });

  it('refuses output of the wrong size', () => {
    expect(() =>
      poolBatch({ hidden: new Float32Array(5), batch: 1, seq: 3, dim: 2, mask: [1, 1, 1] }, 'mean'),
    ).toThrow(/expected 1 x 3 x 2/);
  });
});

const folder =
  process.env.DOWSE_TOKENIZER_FOLDER ??
  (process.env.DOWSE_HOME ? path.join(process.env.DOWSE_HOME, 'models', 'minilm', 'q8') : '');
const haveTokenizer = folder !== '' && existsSync(path.join(folder, 'tokenizer.json'));

// The Model workflow sets this, so a missing tokenizer file there is a failure, not a skip.
it.runIf(process.env.DOWSE_REQUIRE_TOKENIZER === '1')('finds the tokenizer files', () => {
  expect(haveTokenizer).toBe(true);
});

describe.skipIf(!haveTokenizer)('TextTokenizer with the pinned tokenizer files', () => {
  const tokenizer = haveTokenizer ? TextTokenizer.load(folder, 256) : undefined;

  // The ids were produced by the tokenizer of transformers.js 4.3.2 from the same files, and
  // are the same for minilm and bge-small (they share one vocabulary).
  it.each([
    ['Hello world, this is a test.', [101, 7592, 2088, 1010, 2023, 2003, 1037, 3231, 1012, 102]],
    ['dowse finds notes by meaning', [101, 23268, 3366, 4858, 3964, 2011, 3574, 102]],
    ['Café déjà vu — naïve', [101, 7668, 2139, 3900, 24728, 1517, 15743, 102]],
    ['', [101, 102]],
  ])('encodes %j', (text, ids) => {
    expect(tokenizer.encode(text)).toEqual(ids);
  });

  it('cuts a long text to 256 tokens and keeps the closing token last', () => {
    const ids = tokenizer.encode('word '.repeat(1000));
    expect(ids).toHaveLength(256);
    expect(ids[0]).toBe(101);
    expect(ids[255]).toBe(102);
  });

  it('pads a batch to its longest text with the padding id and a zero mask', () => {
    const batch = tokenizer.batch(['Hello world, this is a test.', '']);
    expect(batch.count).toBe(2);
    expect(batch.length).toBe(10);
    expect(Array.from(batch.ids.slice(10, 14))).toEqual([101n, 102n, 0n, 0n]);
    expect(Array.from(batch.attentionMask.slice(10, 14))).toEqual([1n, 1n, 0n, 0n]);
    expect(Array.from(batch.tokenTypeIds).every((x) => x === 0n)).toBe(true);
  });
});
