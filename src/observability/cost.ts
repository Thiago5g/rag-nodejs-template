export interface TokenPrice {
  /** US dollars per 1M tokens. */
  input: number;
  cachedInput?: number;
  output: number;
}

/**
 * Standard list prices, copied on 2026-12-22 from
 * https://developers.openai.com/api/docs/pricing
 * Models that are not listed cost `null`, never a guess: set
 * LLM_INPUT_PRICE_PER_1M and LLM_OUTPUT_PRICE_PER_1M for them.
 */
const LIST_PRICES: Record<string, TokenPrice> = {
  'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
  'gpt-6.1-terra': { input: 1, cachedInput: 0.05, output: 5 },
  'gpt-6.2-sol': { input: 2, cachedInput: 0.1, output: 10 },
  'text-embedding-3-small': { input: 0.02, output: 0 },
  'text-embedding-3-large': { input: 0.13, output: 0 },
};

export interface TokenUsage {
  model: string;
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

/** Estimated cost in US dollars, or null when tokens were used at an unknown price. */
export function estimateCost(usage: TokenUsage, override?: TokenPrice): number | null {
  const { model, inputTokens, cachedInputTokens = 0, outputTokens = 0 } = usage;
  if (inputTokens === 0 && outputTokens === 0) return 0;

  const price = override ?? LIST_PRICES[model];
  if (!price) return null;

  return (
    ((inputTokens - cachedInputTokens) * price.input +
      cachedInputTokens * (price.cachedInput ?? price.input) +
      outputTokens * price.output) /
    1_000_000
  );
}
