import { GoogleGenAI } from "@google/genai";

const DEFAULT_MODEL = "gemini-2.5-flash";
const FALLBACK_MODEL = "gemini-2.0-flash";

function isRateLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    msg.includes("429") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("quota") ||
    msg.includes("rate") ||
    msg.includes("Rate Limit")
  );
}

export class RateLimitError extends Error {
  retryAfterSeconds?: number;
  constructor(message: string, retryAfter?: number) {
    super(message);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfter;
  }
}

async function callModel(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model,
    contents: userPrompt,
    config: {
      systemInstruction: systemPrompt,
      temperature: 0,
      responseMimeType: "application/json",
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error("Gemini returned an empty response");
  }
  return text;
}

function parseRetryAfter(err: Error): number | undefined {
  const match = err.message.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*s/i);
  return match ? Math.ceil(parseFloat(match[1])) : undefined;
}

export async function callGemini(
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY environment variable is not set");
  }

  const primaryModel = process.env.GEMINI_MODEL || DEFAULT_MODEL;

  // Try primary model
  try {
    return await callModel(apiKey, primaryModel, systemPrompt, userPrompt);
  } catch (err) {
    if (!isRateLimitError(err as Error)) {
      throw err; // Not a rate limit — don't retry
    }

    // Try fallback model (only if different from primary)
    const fallback = primaryModel === FALLBACK_MODEL ? "gemini-1.5-flash" : FALLBACK_MODEL;
    try {
      return await callModel(apiKey, fallback, systemPrompt, userPrompt);
    } catch (fallbackErr) {
      // Both models failed — surface as RateLimitError
      const retryAfter = parseRetryAfter(err as Error) ?? parseRetryAfter(fallbackErr as Error);
      throw new RateLimitError(
        "Gemini free-tier quota exceeded on all available models.",
        retryAfter
      );
    }
  }
}
