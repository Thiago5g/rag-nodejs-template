export interface CitationCheck {
  /** True when the answer has no words besides its markers, as small models sometimes reply. */
  empty: boolean;
  /** The answer without markers that point at passages the model never received. */
  text: string;
  /** Passage numbers cited, in order of first appearance. */
  cited: number[];
  /** Numbers the model made up. */
  invalid: number[];
}

/** Matches [1], [1, 2] and [1][2]. */
const MARKER = /\s?\[(\d+(?:\s*,\s*\d+)*)\]/g;

/**
 * Check every `[n]` in an answer against the passages that were provided.
 * This proves a citation points at a real passage, not that the passage
 * supports the claim.
 */
export function checkCitations(answer: string, passageCount: number): CitationCheck {
  const cited = new Set<number>();
  const invalid = new Set<number>();

  const text = answer.replace(MARKER, (marker, list: string) => {
    const numbers = list.split(',').map(Number);
    const valid = numbers.filter((n) => n >= 1 && n <= passageCount);
    for (const n of numbers) (valid.includes(n) ? cited : invalid).add(n);
    if (valid.length === numbers.length) return marker;
    const space = marker.startsWith('[') ? '' : marker[0];
    return valid.length > 0 ? `${space}[${valid.join(', ')}]` : '';
  });

  const empty = answer.replace(MARKER, '').trim() === '';
  return { empty, text, cited: [...cited], invalid: [...invalid] };
}
