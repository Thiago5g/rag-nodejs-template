/** Standard retrieval metrics with binary relevance. `relevant[i]` tells whether result i is relevant. */

export function hitAt(relevant: boolean[], k: number): number {
  return relevant.slice(0, k).includes(true) ? 1 : 0;
}

export function recallAt(relevant: boolean[], k: number, totalRelevant: number): number {
  return relevant.slice(0, k).filter(Boolean).length / totalRelevant;
}

export function reciprocalRankAt(relevant: boolean[], k: number): number {
  const first = relevant.slice(0, k).indexOf(true);
  return first === -1 ? 0 : 1 / (first + 1);
}

export function ndcgAt(relevant: boolean[], k: number, totalRelevant: number): number {
  const gain = (rank: number) => 1 / Math.log2(rank + 2);
  const dcg = relevant.slice(0, k).reduce((sum, r, i) => sum + (r ? gain(i) : 0), 0);
  let ideal = 0;
  for (let i = 0; i < Math.min(k, totalRelevant); i++) ideal += gain(i);
  return dcg / ideal;
}

export function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function round(value: number, digits = 3): number {
  return Number(value.toFixed(digits));
}
