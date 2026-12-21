import { describe, expect, it } from 'vitest';
import { FlatIndex } from '../src/vector/flat.js';
import { TopK } from '../src/vector/topk.js';

/** Small seeded generator so the tests are repeatable. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function unitVectors(count: number, dim: number, seed: number): Float32Array {
  const next = rng(seed);
  const data = new Float32Array(count * dim);
  for (let i = 0; i < count; i++) {
    let norm = 0;
    for (let d = 0; d < dim; d++) {
      const x = next() * 2 - 1;
      data[i * dim + d] = x;
      norm += x * x;
    }
    norm = Math.sqrt(norm);
    for (let d = 0; d < dim; d++) data[i * dim + d]! /= norm;
  }
  return data;
}

/** Scores everything and sorts it all: slow, obviously right. */
function naive(ids: number[], data: Float32Array, dim: number, query: Float32Array, k: number) {
  const all = ids.map((id, i) => {
    let dot = 0;
    for (let d = 0; d < dim; d++) dot += query[d]! * data[i * dim + d]!;
    return { id, score: dot };
  });
  return all.sort((a, b) => b.score - a.score || a.id - b.id).slice(0, k);
}

describe('TopK', () => {
  it('keeps the best k, best first', () => {
    const top = new TopK(3);
    [5, 1, 9, 3, 7, 8].forEach((score, i) => top.push(i, score));
    expect(top.toSorted()).toEqual([
      { id: 2, score: 9 },
      { id: 5, score: 8 },
      { id: 4, score: 7 },
    ]);
  });

  it('breaks ties by the smaller id, whatever the arrival order', () => {
    const forward = new TopK(2);
    const backward = new TopK(2);
    [10, 20, 30, 40].forEach((id) => forward.push(id, 1));
    [40, 30, 20, 10].forEach((id) => backward.push(id, 1));
    expect(forward.toSorted()).toEqual([
      { id: 10, score: 1 },
      { id: 20, score: 1 },
    ]);
    expect(backward.toSorted()).toEqual(forward.toSorted());
  });

  it('handles k of zero and fewer entries than k', () => {
    const none = new TopK(0);
    none.push(1, 5);
    expect(none.toSorted()).toEqual([]);
    const few = new TopK(10);
    few.push(1, 0.5);
    few.push(2, 0.7);
    expect(few.toSorted().map((s) => s.id)).toEqual([2, 1]);
    expect(few.threshold).toBe(-Infinity);
  });
});

describe('FlatIndex', () => {
  it('returns exactly what a full sort returns, on random vectors', () => {
    const dim = 24;
    const count = 800;
    const data = unitVectors(count, dim, 1);
    // Ids that are not 0..n-1, as real chunk ids are not.
    const ids = Array.from({ length: count }, (_, i) => 1000 + i * 3);
    const index = new FlatIndex({ ids, data, dimension: dim });
    const queries = unitVectors(25, dim, 2);
    for (let q = 0; q < 25; q++) {
      const query = queries.slice(q * dim, (q + 1) * dim);
      for (const k of [1, 10, 100]) {
        expect(index.search(query, k)).toEqual(naive(ids, data, dim, query, k));
      }
    }
  });

  it('ranks duplicate vectors by id', () => {
    const v = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]);
    const index = new FlatIndex({ ids: [7, 3, 5], data: v, dimension: 3 });
    expect(index.search(new Float32Array([1, 0, 0]), 3).map((s) => s.id)).toEqual([3, 5, 7]);
  });

  it('is empty-safe', () => {
    const index = new FlatIndex({ ids: [], data: new Float32Array(0), dimension: 4 });
    expect(index.search(new Float32Array(4), 5)).toEqual([]);
  });

  it('refuses a query of another dimension, and a block that does not fit', () => {
    const index = new FlatIndex({ ids: [1], data: new Float32Array(4), dimension: 4 });
    expect(() => index.search(new Float32Array(3), 1)).toThrow(/3 dimensions .* 4/);
    expect(() => new FlatIndex({ ids: [1, 2], data: new Float32Array(5), dimension: 4 })).toThrow(
      /do not fit/,
    );
  });
});
