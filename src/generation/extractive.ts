import { NO_ANSWER, type AnswerGenerator, type GeneratedText, type Passage } from './generator.js';

const MAX_SENTENCES = 2;

const STOPWORDS = new Set(
  `a an and are as at be by can do does for from had has have how i if in is it its me my of on or
   our that the their there this to was we what when where which who why will with you your`.split(
    /\s+/,
  ),
);

/**
 * Answers by quoting the retrieved sentences that share most words with the
 * question. It is not a language model: it exists so the project runs end to
 * end, citations included, with no API key.
 */
export class ExtractiveGenerator implements AnswerGenerator {
  async generate(question: string, passages: Passage[]): Promise<GeneratedText> {
    const terms = new Set(tokenize(question));

    const ranked = passages
      .flatMap((passage) =>
        splitSentences(passage.content).map((sentence) => {
          const words = new Set(tokenize(sentence));
          const matches = [...terms].filter((term) => words.has(term)).length;
          return { sentence, number: passage.number, matches };
        }),
      )
      .filter((candidate) => candidate.matches > 0)
      // The sort is stable, so ties keep the retrieval order.
      .sort((a, b) => b.matches - a.matches);
    const best = ranked.filter((r) => r.matches === ranked[0].matches).slice(0, MAX_SENTENCES);

    return {
      text: best.map((b) => `${b.sentence} [${b.number}]`).join('\n') || NO_ANSWER,
      model: 'extractive',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
    };
  }
}

function splitSentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^[#>\-*\s]+/, '').trim())
    .filter((s) => s.length > 0);
}

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => !STOPWORDS.has(w));
}
