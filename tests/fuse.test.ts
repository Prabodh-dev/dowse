import { describe, expect, it } from 'vitest';
import { reciprocalRankFusion } from '../src/search/fuse.js';

const ids = (items: { id: number }[]): number[] => items.map((i) => i.id);

describe('reciprocalRankFusion', () => {
  it('scores 1 / (k + rank) for each list and adds the scores', () => {
    const fused = reciprocalRankFusion(
      [
        [10, 20],
        [20, 30],
      ],
      60,
    );
    const byId = new Map(fused.map((f) => [f.id, f]));
    expect(byId.get(10)?.score).toBeCloseTo(1 / 61, 12);
    expect(byId.get(20)?.score).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(byId.get(30)?.score).toBeCloseTo(1 / 62, 12);
  });

  it('puts an item that both lists found above items only one list found', () => {
    // 3 is third in one list and first in the other: 1/63 + 1/61 beats 1 (1/61 alone).
    expect(
      ids(
        reciprocalRankFusion(
          [
            [1, 2, 3],
            [3, 4, 5],
          ],
          60,
        ),
      ),
    ).toEqual([3, 1, 2, 4, 5]);
  });

  it('keeps items that only one retriever found, with null for the other rank', () => {
    const fused = reciprocalRankFusion([[1, 2], [3]], 60);
    const one = fused.find((f) => f.id === 1);
    const three = fused.find((f) => f.id === 3);
    expect(one?.ranks).toEqual([1, null]);
    expect(three?.ranks).toEqual([null, 1]);
    expect(ids(fused)).toEqual([1, 3, 2]);
  });

  it('handles empty lists', () => {
    expect(reciprocalRankFusion([], 60)).toEqual([]);
    expect(reciprocalRankFusion([[], []], 60)).toEqual([]);
    const only = reciprocalRankFusion([[], [7, 8]], 60);
    expect(ids(only)).toEqual([7, 8]);
    expect(only[0]?.ranks).toEqual([null, 1]);
  });

  it('breaks exact ties by best rank, then by the earlier list, then by id', () => {
    // 1 is first in list 0, 2 is first in list 1: equal scores, equal best rank, so list 0 wins.
    expect(ids(reciprocalRankFusion([[1], [2]], 60))).toEqual([1, 2]);
    // The same two items with the lists swapped: the order follows the lists, not the ids.
    expect(ids(reciprocalRankFusion([[2], [1]], 60))).toEqual([2, 1]);
    // Ranks (2, 5) and (5, 2) have the same score; the one that is better in the first list wins.
    const lists = [
      [100, 8, 9, 10, 11],
      [200, 11, 9, 10, 8],
    ];
    const fused = reciprocalRankFusion(lists, 60);
    expect(fused.find((f) => f.id === 8)?.score).toBeCloseTo(
      fused.find((f) => f.id === 11)!.score,
      12,
    );
    expect(ids(fused).indexOf(8)).toBeLessThan(ids(fused).indexOf(11));
  });

  it('gives the same order every time', () => {
    const lists = [
      [5, 3, 9, 1],
      [1, 9, 4, 5],
    ];
    const first = ids(reciprocalRankFusion(lists, 20));
    for (let i = 0; i < 5; i++) expect(ids(reciprocalRankFusion(lists, 20))).toEqual(first);
  });

  it('counts an id repeated inside one list once, at its first position', () => {
    const fused = reciprocalRankFusion([[4, 4, 5]], 60);
    expect(ids(fused)).toEqual([4, 5]);
    expect(fused[0]?.score).toBeCloseTo(1 / 61, 12);
    expect(fused[1]?.ranks).toEqual([3]);
  });

  it('a smaller k weights the top ranks more', () => {
    // List A puts x first and y second; list B puts y first and z second. With a small k the first
    // places count for much more than the second places.
    const small = reciprocalRankFusion(
      [
        ['x', 'y'],
        ['y', 'z'],
      ].map((l) => l.map((s) => s.charCodeAt(0))),
      1,
    );
    expect(small[0]?.id).toBe('y'.charCodeAt(0));
  });

  it('rejects a negative or non-finite k', () => {
    expect(() => reciprocalRankFusion([[1]], -1)).toThrow(RangeError);
    expect(() => reciprocalRankFusion([[1]], Number.NaN)).toThrow(RangeError);
  });

  it('does not change its input', () => {
    const lists = [
      [1, 2],
      [2, 1],
    ];
    reciprocalRankFusion(lists, 60);
    expect(lists).toEqual([
      [1, 2],
      [2, 1],
    ]);
  });
});
