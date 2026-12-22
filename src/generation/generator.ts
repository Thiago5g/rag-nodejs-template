export interface Passage {
  /** 1-based number the answer uses to cite this passage. */
  number: number;
  source: string;
  content: string;
}

export interface GeneratedText {
  text: string;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/** Turns a question and numbered passages into a text with `[n]` citations. */
export interface AnswerGenerator {
  generate(question: string, passages: Passage[]): Promise<GeneratedText>;
}

export const NO_ANSWER = "I don't have enough information to answer that question.";
