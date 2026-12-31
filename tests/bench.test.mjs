import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { improvement } from '../bench/blocks/cache.mjs';
import { gaussian, rng } from '../bench/lib/rng.mjs';
import { median, percentile, summarize } from '../bench/lib/stats.mjs';
import { buildTexts, sentencePool, splitSentences } from '../bench/lib/text.mjs';
import { NOISE_NORM, derivedVectors, perturbInto } from '../bench/lib/vectors.mjs';
import {
  BUDGET_MS,
  cellText,
  crossings,
  largestPhase,
  cacheBudgetSection,
  cacheCostSection,
  cacheSection,
  renderReport,
  renderSummary,
  worstMedian,
} from '../bench/report.mjs';

const sample = JSON.parse(
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'bench', 'sample-result.json'), 'utf8'),
);

describe('statistics', () => {
  it('computes the median and percentiles by interpolation', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(percentile([1, 2, 3, 4, 5], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4, 5], 100)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5], 25)).toBe(2);
    expect(
      percentile(
        Array.from({ length: 101 }, (_, i) => i),
        95,
      ),
    ).toBe(95);
    expect(percentile([10], 95)).toBe(10);
    expect(() => percentile([], 50)).toThrow();
  });

  it('summarises a run and flags it unstable when the IQR is above 20 percent of the median', () => {
    const steady = summarize([100, 101, 99, 100, 102, 98, 100, 101, 99, 100]);
    expect(steady).toMatchObject({ n: 10, median: 100, min: 98, max: 102, unstable: false });
    expect(steady.iqr).toBeLessThan(5);
    const noisy = summarize([50, 60, 100, 150, 200, 55, 160, 180]);
    expect(noisy.unstable).toBe(true);
    // Exactly at the line is not above it.
    const edge = summarize([90, 100, 110]);
    expect(edge.iqr).toBe(10);
    expect(edge.unstable).toBe(false);
    expect(summarize([100, 100, 100, 100, 130, 130]).iqr).toBeGreaterThan(0);
  });
});

describe('seeded numbers', () => {
  it('give the same sequence for the same seed and another for another seed', () => {
    const a = rng(7);
    const b = rng(7);
    const c = rng(8);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(first);
    for (const x of first) expect(x).toBeGreaterThanOrEqual(0);
    for (const x of first) expect(x).toBeLessThan(1);
  });

  it('draws normal numbers with a mean near 0 and a spread near 1', () => {
    const normal = gaussian(rng(3));
    const xs = Array.from({ length: 20000 }, () => normal());
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const variance = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length;
    expect(Math.abs(mean)).toBeLessThan(0.05);
    expect(Math.abs(variance - 1)).toBeLessThan(0.05);
  });
});

describe('recombined text', () => {
  const chunks = Array.from(
    { length: 40 },
    (_, i) =>
      `Chunk ${i} starts here and says something about templates. The second sentence number ${i} mentions a queryset and a model. ` +
      `A third one talks about middleware ${i % 5} and sessions. Fourth: the cache backend is set in settings for item ${i}.`,
  );

  it('splits sentences at the end of a sentence followed by a capital letter', () => {
    expect(splitSentences('One thing. Another thing! A third? lower case stays. Done.')).toEqual([
      'One thing.',
      'Another thing!',
      'A third? lower case stays.',
      'Done.',
    ]);
    expect(splitSentences('First paragraph.\n\nSecond paragraph.')).toEqual([
      'First paragraph.',
      'Second paragraph.',
    ]);
  });

  it('builds the same texts for the same seed, of the size of real chunks, with no duplicates', () => {
    const pool = sentencePool(chunks);
    expect(pool.length).toBeGreaterThan(40);
    const a = buildTexts({ pool, count: 200, seed: 5, realChunks: chunks });
    const b = buildTexts({ pool, count: 200, seed: 5, realChunks: chunks });
    const c = buildTexts({ pool, count: 200, seed: 6, realChunks: chunks });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(new Set(a).size).toBe(200);
    const real = new Set(chunks);
    for (const text of a) {
      expect(real.has(text)).toBe(false);
      expect(text.split(/\s+/).length).toBeGreaterThanOrEqual(45);
    }
  });

  it('uses only sentences of the pool, so the vocabulary is the real one', () => {
    const pool = sentencePool(chunks);
    const vocabulary = new Set(chunks.join(' ').split(/\s+/));
    for (const text of buildTexts({ pool, count: 30, seed: 1 })) {
      for (const word of text.split(/\s+/)) expect(vocabulary.has(word)).toBe(true);
    }
  });

  it('refuses a pool that is too small to recombine', () => {
    expect(() => buildTexts({ pool: ['Only one sentence here.'], count: 3, seed: 1 })).toThrow();
  });
});

describe('derived vectors', () => {
  const dim = 16;
  const base = (() => {
    const next = rng(11);
    const data = new Float32Array(dim * 5);
    for (let v = 0; v < 5; v++) {
      let norm = 0;
      for (let d = 0; d < dim; d++) {
        data[v * dim + d] = next() - 0.5;
        norm += data[v * dim + d] ** 2;
      }
      for (let d = 0; d < dim; d++) data[v * dim + d] /= Math.sqrt(norm);
    }
    return data;
  })();
  const norm = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

  it('are unit length, deterministic by seed, and close to a real vector', () => {
    const a = [...derivedVectors({ baseData: base, dim, count: 50, seed: 3 })];
    const b = [...derivedVectors({ baseData: base, dim, count: 50, seed: 3 })];
    const c = [...derivedVectors({ baseData: base, dim, count: 50, seed: 4 })];
    expect(a.map((v) => [...v])).toEqual(b.map((v) => [...v]));
    expect(a.map((v) => [...v])).not.toEqual(c.map((v) => [...v]));
    for (const v of a) {
      expect(v).toBeInstanceOf(Float32Array);
      expect(v.length).toBe(dim);
      expect(Math.abs(norm(v) - 1)).toBeLessThan(1e-5);
      let best = -1;
      for (let r = 0; r < 5; r++) {
        let dot = 0;
        for (let d = 0; d < dim; d++) dot += v[d] * base[r * dim + d];
        best = Math.max(best, dot);
      }
      expect(best).toBeGreaterThan(1 - NOISE_NORM); // a small perturbation, not a new direction
      expect(best).toBeLessThan(1); // and never a copy
    }
  });

  it('renormalises whatever the noise adds', () => {
    const out = new Float32Array(dim);
    perturbInto(out, base.subarray(0, dim), gaussian(rng(1)), 2);
    expect(Math.abs(norm(out) - 1)).toBeLessThan(1e-5);
  });

  it('refuses an empty base', () => {
    expect(() => [
      ...derivedVectors({ baseData: new Float32Array(0), dim, count: 1, seed: 1 }),
    ]).toThrow();
  });
});

describe('the report generator', () => {
  it('reads the repeats of a cell and judges the budget on the worst median', () => {
    const semantic = sample.search[0].modes.semantic.fresh;
    expect(cellText(semantic)).toBe('400 / 1200*');
    expect(worstMedian(semantic)).toBe(1200);
    const c = crossings(sample);
    expect(c.semantic).toMatchObject({ firstAbove: 1000, atBudgetSize: 900, met: true });
    expect(c.keyword).toMatchObject({ firstAbove: null, largestMeasured: 100000, met: null });
    expect(BUDGET_MS).toBe(1000);
  });

  it('names the largest phase, ignoring the total and the process start', () => {
    expect(largestPhase(sample.search[1].modes.semantic.phases)).toBe('readVectors');
    expect(largestPhase({ processStart: 500, importModules: 20, total: 520 })).toBe(
      'importModules',
    );
  });

  it('writes a document with every table, from the numbers of the file and only those', () => {
    const text = renderReport([sample]);
    expect(text).toContain('# Benchmarks');
    expect(text).toContain('## sample-machine');
    expect(text).toContain('| 100,000 | 900 | 950 | 850 | 1000 | 30 | 90.0 |');
    expect(text).toContain('| 1,000 | 400 / 1200* |');
    expect(text).toContain('**readVectors**');
    expect(text).toContain('first size above 1.0 s'.replace('first', 'First'));
    expect(text).toContain('Example CPU');
    expect(text).toContain('`0123456`');
    expect(text).toContain('median 310 ms');
    expect(text).toContain('| 1 | skip | 20.0 | 500 | (copied) | 800 | 700 |');
    expect(text).toContain('Tarball: 120,000 bytes.');
    // The same input always gives the same document.
    expect(renderReport([sample])).toBe(text);
  });
});

describe('the vector cache comparison', () => {
  const cacheSample = JSON.parse(
    readFileSync(path.join(import.meta.dirname, 'fixtures', 'bench', 'sample-cache.json'), 'utf8'),
  );

  it('computes the improvement as one minus the median with the cache over the median without', () => {
    expect(improvement(450, 640)).toBeCloseTo(0.2969, 4);
    expect(improvement(640, 640)).toBe(0);
    expect(improvement(800, 640)).toBeLessThan(0);
  });

  it('prints one row per mode with the improvement and marks unstable arms', () => {
    const table = cacheSection([cacheSample]);
    expect(table).toContain(
      '| sample-system | semantic | 100,000 | 640 | 450 | 29.7 % | 660 / 470 | 310 / 120 |',
    );
    expect(table).toContain('| sample-system | hybrid | 100,000 | 650 | 500 | 23.1 % (unstable) |');
  });

  it('adds the comparison, the cache-on budget table and the cost to the full report', () => {
    const full = { ...sample, label: 'sample-system', cacheAB: cacheSample.cacheAB };
    const report = renderReport([full]);
    expect(report).toContain('## The vector cache, on and off');
    expect(report).toContain('### The budget with the cache on');
    expect(report).toContain('| `sample-system` | semantic | 100,000 | 450 ms | met | modelLoad |');
    expect(report).toContain('cache off');
    expect(cacheCostSection([{ ...cacheSample, label: 'sample-system' }])).toContain(
      '| `sample-system` | 100,000 | 156,800,064 | 373 / 420 |',
    );
    expect(renderReport([sample])).not.toContain('The vector cache, on and off');
    expect(cacheBudgetSection([sample])).toBe('');
    expect(renderReport([full])).toBe(report); // the same input, the same text
  });

  it('is part of the job summary, and results without the block add nothing', () => {
    expect(renderSummary([cacheSample])).toContain('Vector cache on and off');
    expect(cacheSection([{ label: 'x', search: [] }])).toBe('');
  });
});
