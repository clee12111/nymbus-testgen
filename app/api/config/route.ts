import { NextRequest, NextResponse } from "next/server";
import { callGemini, RateLimitError } from "@/lib/llm";
import { normalizeAndValidate } from "@/lib/extract";
import { buildSystemPrompt } from "@/lib/system-prompt";
import { ConfigSchema } from "@/lib/schema";

export async function POST(req: NextRequest) {
  let body: { description?: string; prior_config?: unknown; seed?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        status: "error",
        config: null,
        assumptions: [],
        clarifications: [],
        warnings: [],
        error: "Invalid JSON in request body.",
      },
      { status: 400 }
    );
  }

  const { description, prior_config, seed } = body;

  if (!description || typeof description !== "string" || description.trim().length === 0) {
    return NextResponse.json(
      {
        status: "error",
        config: null,
        assumptions: [],
        clarifications: [],
        warnings: [],
        error: "A non-empty 'description' field is required.",
      },
      { status: 400 }
    );
  }

  // Quick vagueness check — save an API call on obviously underspecified input
  const BANKING_KEYWORDS = /\b(check|sav|cd|money\s*market|mma|share\s*draft|certificate|credit\s*union|bank|overdraft|dormant|account|deposit)\b/i;
  if (!prior_config && description.trim().length < 30 && !BANKING_KEYWORDS.test(description)) {
    return NextResponse.json({
      status: "needs_clarification",
      config: null,
      assumptions: [],
      clarifications: [
        "Your description doesn't mention specific banking products. Please describe the institution — for example: what types of accounts (checking, savings, CDs, money market)? How many of each? Any edge cases like overdraft, dormant accounts, or large cash transactions?",
      ],
      warnings: [],
    });
  }

  let validPriorConfig = undefined;
  if (prior_config) {
    const priorResult = ConfigSchema.safeParse(prior_config);
    if (priorResult.success) {
      validPriorConfig = priorResult.data;
    }
  }

  const systemPrompt = buildSystemPrompt(validPriorConfig);
  let rawJson: string;
  try {
    rawJson = await callGemini(systemPrompt, description.trim());
  } catch (err) {
    // Rate limit / quota — structured, calm response
    if (err instanceof RateLimitError) {
      return NextResponse.json(
        {
          status: "rate_limited",
          config: null,
          assumptions: [],
          clarifications: [],
          warnings: [],
          error:
            "The AI is briefly at its free-tier limit. Try one of the example presets below, or retry in a moment.",
          retry_after: err.retryAfterSeconds ?? null,
        },
        { status: 200 } // 200 so the UI handles it as structured data, not a fetch error
      );
    }

    const message = err instanceof Error ? err.message : "Unknown error calling Gemini";

    if (message.includes("API_KEY") || message.includes("not set")) {
      return NextResponse.json(
        {
          status: "error",
          config: null,
          assumptions: [],
          clarifications: [],
          warnings: [],
          error: "Server configuration error: Gemini API key is not set.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        status: "error",
        config: null,
        assumptions: [],
        clarifications: [],
        warnings: [],
        error: `LLM call failed: ${message}`,
      },
      { status: 502 }
    );
  }

  const result = normalizeAndValidate(rawJson, validPriorConfig, description.trim());

  return NextResponse.json({
    status: result.status,
    config: result.config,
    assumptions: result.assumptions,
    clarifications: result.clarifications,
    warnings: result.warnings,
    ...(result.error ? { error: result.error } : {}),
    ...(seed !== undefined && result.config ? { seed } : {}),
  });
}
