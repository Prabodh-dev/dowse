import type { Scored } from './types.js';

/** True when a ranks below b: a lower score, or the same score and a larger id. */
function worse(scoreA: number, idA: number, scoreB: number, idB: number): boolean {
  return scoreA < scoreB || (scoreA === scoreB && idA > idB);
}

/**
 * Keeps the best k entries seen so far in a binary heap whose root is the worst of them, so a
 * new entry is compared with one value and the rest of the scan costs nothing. Ties are broken
 * by id, which makes the result deterministic.
 */
export class TopK {
  private readonly scores: number[] = [];
  private readonly ids: number[] = [];

  constructor(private readonly k: number) {}

  get size(): number {
    return this.ids.length;
  }

  /** The lowest score that could still enter the heap (-Infinity while it is not full). */
  get threshold(): number {
    return this.ids.length < this.k ? -Infinity : this.scores[0]!;
  }

  push(id: number, score: number): void {
    if (this.k <= 0) return;
    if (this.ids.length < this.k) {
      this.ids.push(id);
      this.scores.push(score);
      this.up(this.ids.length - 1);
    } else if (worse(this.scores[0]!, this.ids[0]!, score, id)) {
      this.ids[0] = id;
      this.scores[0] = score;
      this.down(0);
    }
  }

  /** Best first. */
  toSorted(): Scored[] {
    const out = this.ids.map((id, i) => ({ id, score: this.scores[i]! }));
    return out.sort((a, b) => b.score - a.score || a.id - b.id);
  }

  private swap(i: number, j: number): void {
    [this.ids[i], this.ids[j]] = [this.ids[j]!, this.ids[i]!];
    [this.scores[i], this.scores[j]] = [this.scores[j]!, this.scores[i]!];
  }

  private up(index: number): void {
    let i = index;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!worse(this.scores[i]!, this.ids[i]!, this.scores[parent]!, this.ids[parent]!)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  private down(index: number): void {
    let i = index;
    const n = this.ids.length;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let smallest = i;
      if (
        left < n &&
        worse(this.scores[left]!, this.ids[left]!, this.scores[smallest]!, this.ids[smallest]!)
      ) {
        smallest = left;
      }
      if (
        right < n &&
        worse(this.scores[right]!, this.ids[right]!, this.scores[smallest]!, this.ids[smallest]!)
      ) {
        smallest = right;
      }
      if (smallest === i) return;
      this.swap(i, smallest);
      i = smallest;
    }
  }
}
