/** One item of a fused ranking. */
export interface FusedItem {
  id: number;
  /** The sum of 1 / (k + rank) over the lists that returned the item. */
  score: number;
  /** The 1-based rank the item had in each input list, or null when that list did not return it. */
  ranks: (number | null)[];
}

/**
 * Reciprocal rank fusion. An item that a list ranked at position r (1 is best) gets 1 / (k + r)
 * from that list, and the scores of the lists are added. Only the positions count, never the
 * scores of the individual retrievers, which are not comparable (BM25 against cosine).
 *
 * The result is ordered by score, best first. Ties are broken the same way every time: the item
 * with the better best rank first, then the one whose best rank came from an earlier list, then
 * the lower id. An id that appears twice in one list counts once, at its first position.
 * Empty lists are allowed and contribute nothing.
 */
export function reciprocalRankFusion(
  lists: readonly (readonly number[])[],
  k: number,
): FusedItem[] {
  if (!Number.isFinite(k) || k < 0) throw new RangeError('k must be a number of 0 or more');
  const items = new Map<number, FusedItem & { bestRank: number; bestList: number }>();
  lists.forEach((list, listIndex) => {
    list.forEach((id, position) => {
      const rank = position + 1;
      let item = items.get(id);
      if (!item) {
        item = {
          id,
          score: 0,
          ranks: lists.map(() => null),
          bestRank: rank,
          bestList: listIndex,
        };
        items.set(id, item);
      }
      if (item.ranks[listIndex] !== null) return; // a repeat inside one list
      item.ranks[listIndex] = rank;
      item.score += 1 / (k + rank);
      if (rank < item.bestRank) {
        item.bestRank = rank;
        item.bestList = listIndex;
      }
    });
  });
  return [...items.values()]
    .sort(
      (a, b) =>
        b.score - a.score || a.bestRank - b.bestRank || a.bestList - b.bestList || a.id - b.id,
    )
    .map(({ id, score, ranks }) => ({ id, score, ranks }));
}
