/**
 * GPT evals call the OpenAI Responses API with the repo's own `OPENAI_API_KEY`, or another
 * Responses endpoint named by `ORBICIENT_EVAL_OPENAI_URL`.
 */
export const openaiConfig = () => {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    throw new Error(
      "Set OPENAI_API_KEY in the repo root .env to run GPT evals. Set ORBICIENT_EVAL_OPENAI_URL to use another Responses API endpoint.",
    );
  }
  return {
    url: (process.env.ORBICIENT_EVAL_OPENAI_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
    headers: { Authorization: `Bearer ${key}` },
  };
};
