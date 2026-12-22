import { describe, expect, it } from 'vitest';
import { hitAt, median, ndcgAt, recallAt, reciprocalRankAt } from '../evals/metrics.js';

describe('retrieval metrics', () => {
  const relevant = [false, true, false, true];

  it('hit, recall and reciprocal rank', () => {
    expect(hitAt(relevant, 1)).toBe(0);
    expect(hitAt(relevant, 2)).toBe(1);
    expect(recallAt(relevant, 4, 4)).toBe(0.5);
    expect(reciprocalRankAt(relevant, 10)).toBe(0.5);
    expect(reciprocalRankAt([false], 10)).toBe(0);
  });

  it('nDCG compares with the best possible order', () => {
    expect(ndcgAt([true, true, false], 10, 2)).toBe(1);
    // (1/log2(3) + 1/log2(5)) / (1/log2(2) + 1/log2(3))
    expect(ndcgAt(relevant, 10, 2)).toBeCloseTo(0.6509, 4);
    expect(ndcgAt([], 10, 1)).toBe(0);
  });

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
