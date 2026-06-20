import { ConfigSchema } from "./schema";
import type { Config } from "./schema";

export interface ExtractionResult {
  status: "ready" | "needs_clarification" | "error";
  config: Config | null;
  assumptions: string[];
  clarifications: string[];
  warnings: string[];
  error?: string;
}

// ── Defaults for non-critical gaps ──────────────────────────────────────────

const DEFAULTS: Record<string, { value: unknown; label: string }> = {
  "history_months": {
    value: 3,
    label: "history_months defaulted to 3",
  },
  "txn_profile": {
    value: {
      avg_txns_per_account_per_month: 12,
      mix: {
        DEP: 0.20, WDL: 0.10, ACH_CR: 0.20, ACH_DR: 0.15,
        CHK_PAID: 0.10, XFER: 0.10, FEE: 0.05, INT: 0.10,
      },
    },
    label: "txn_profile defaulted to a typical community-bank transaction mix",
  },
  "edge_flags": {
    value: {
      dormant_pct: 0.05, joint_pct: 0.15, nsf_events: 3,
      large_cash_pct: 0.03, structuring_pattern: false, closed_pct: 0.05,
    },
    label: "edge_flags defaulted to modest values (5% dormant, 15% joint, 3 NSF events, 3% large cash, 5% closed)",
  },
  "size_guard": {
    value: { max_accounts: 50, max_transactions: 2000 },
    label: "size_guard defaulted to 50 accounts / 2000 transactions",
  },
};

// ── JSON repair ─────────────────────────────────────────────────────────────

function repairJson(raw: string): string {
  let s = raw.trim();

  // Strip markdown code fences
  s = s.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/, "");
  s = s.trim();

  // Strip leading prose before first { or [
  const firstBrace = s.indexOf("{");
  if (firstBrace > 0) {
    s = s.slice(firstBrace);
  }

  // Strip trailing prose after last } or ]
  const lastBrace = s.lastIndexOf("}");
  if (lastBrace >= 0 && lastBrace < s.length - 1) {
    s = s.slice(0, lastBrace + 1);
  }

  // Remove trailing commas before } or ]
  s = s.replace(/,\s*([}\]])/g, "$1");

  return s;
}

// ── Zod error → human-readable clarification ────────────────────────────────

function zodIssueToClarification(issue: { path: (string | number)[]; message: string }): string {
  const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
  const msg = issue.message;

  if (msg.includes("mix must sum to 1.0")) {
    return "The transaction mix percentages must add up to 100%. Please adjust the split.";
  }
  if (msg.includes("CD products require term_months")) {
    return "Each CD product needs a term length in months (e.g. 6, 12, 24). How long are the CDs?";
  }
  if (msg.includes("overdraft_allowed_pct is only valid on CHK")) {
    return `Overdraft protection was specified on a non-checking product at ${path}. Only checking accounts can have overdraft.`;
  }
  if (msg.includes("balance_range min must be")) {
    return `The minimum balance is higher than the maximum at ${path}. Please check the balance range.`;
  }
  if (msg.includes("Invalid enum value")) {
    return `Invalid value at ${path}: ${msg}. Allowed account types: CHK, SAV, MMA, CD. Allowed institution types: bank, credit_union.`;
  }
  if (msg.includes("Required")) {
    return `Missing required field: ${path}.`;
  }

  return `Validation issue at ${path}: ${msg}`;
}

// ── FIX 2: Mix renormalization ──────────────────────────────────────────────

const MIX_TOLERANCE_LOW = 0.90;
const MIX_TOLERANCE_HIGH = 1.10;

function tryRenormalizeMix(
  parsed: Record<string, unknown>,
  assumptions: string[]
): void {
  const tp = parsed.txn_profile as Record<string, unknown> | undefined;
  if (!tp?.mix || typeof tp.mix !== "object") return;

  const mix = tp.mix as Record<string, number>;
  const keys = ["DEP", "WDL", "ACH_CR", "ACH_DR", "CHK_PAID", "XFER", "FEE", "INT"];

  // Check all keys are present and numeric
  for (const k of keys) {
    if (typeof mix[k] !== "number") return;
  }

  const sum = keys.reduce((s, k) => s + mix[k], 0);

  // Already within Zod's ±0.001 tolerance — no action needed
  if (Math.abs(sum - 1.0) <= 0.001) return;

  // Within our broader tolerance — renormalize
  if (sum >= MIX_TOLERANCE_LOW && sum <= MIX_TOLERANCE_HIGH) {
    for (const k of keys) {
      mix[k] = Math.round((mix[k] / sum) * 10000) / 10000;
    }
    // Fix any residual rounding: adjust the largest value
    const newSum = keys.reduce((s, k) => s + mix[k], 0);
    const diff = 1.0 - newSum;
    if (Math.abs(diff) > 0.00001) {
      const largest = keys.reduce((a, b) => (mix[a] >= mix[b] ? a : b));
      mix[largest] = Math.round((mix[largest] + diff) * 10000) / 10000;
    }
    assumptions.push(
      `Transaction mix normalized to total 100% (was ${(sum * 100).toFixed(1)}%).`
    );
  }
  // If outside tolerance, leave it — Zod will reject and produce a clarification
}

// ── FIX 1: Material inference summary ───────────────────────────────────────

const TYPE_LABELS: Record<string, string> = {
  CHK: "Checking", SAV: "Savings", MMA: "Money Market", CD: "CD",
};

const MIX_LABELS: Record<string, string> = {
  DEP: "deposits", WDL: "withdrawals", ACH_CR: "ACH credits",
  ACH_DR: "ACH debits", CHK_PAID: "checks paid", XFER: "transfers",
  FEE: "fees", INT: "interest",
};

function summarizeMaterialInferences(config: Config, assumptions: string[]): void {
  // Per-product summary
  for (const p of config.products_in_scope) {
    const label = TYPE_LABELS[p.type] ?? p.type;
    const parts: string[] = [`${p.num_accounts} accounts`];
    parts.push(`$${p.balance_range[0].toLocaleString()}–$${p.balance_range[1].toLocaleString()} balance range`);
    if (p.interest_rate !== undefined && p.interest_rate > 0) {
      parts.push(`${(p.interest_rate * 100).toFixed(2)}% interest rate`);
    }
    if (p.min_balance > 0) {
      parts.push(`$${p.min_balance.toLocaleString()} minimum balance`);
    }
    if (p.type === "CHK" && p.overdraft_allowed_pct !== undefined && p.overdraft_allowed_pct > 0) {
      parts.push(`${(p.overdraft_allowed_pct * 100).toFixed(0)}% with overdraft protection`);
    }
    if (p.type === "CD" && p.term_months) {
      parts.push(`${p.term_months}-month term`);
    }
    assumptions.push(`${label}: ${parts.join(", ")}`);
  }

  // Transaction mix summary
  const mix = config.txn_profile.mix;
  const sorted = Object.entries(mix)
    .filter(([, v]) => v > 0)
    .sort(([, a], [, b]) => b - a);
  const topParts = sorted
    .slice(0, 4)
    .map(([k, v]) => `${(v * 100).toFixed(0)}% ${MIX_LABELS[k] ?? k}`);
  assumptions.push(
    `Transaction mix: ${topParts.join(", ")}${sorted.length > 4 ? ", and others" : ""} — averaging ${config.txn_profile.avg_txns_per_account_per_month} transactions per account per month`
  );

  // Edge flags summary
  const ef = config.edge_flags;
  const edgeParts: string[] = [];
  if (ef.dormant_pct > 0) edgeParts.push(`${(ef.dormant_pct * 100).toFixed(0)}% dormant`);
  if (ef.joint_pct > 0) edgeParts.push(`${(ef.joint_pct * 100).toFixed(0)}% joint`);
  if (ef.nsf_events > 0) edgeParts.push(`${ef.nsf_events} NSF events`);
  if (ef.large_cash_pct > 0) edgeParts.push(`${(ef.large_cash_pct * 100).toFixed(0)}% large cash (CTR)`);
  if (ef.closed_pct > 0) edgeParts.push(`${(ef.closed_pct * 100).toFixed(0)}% closed`);
  if (ef.structuring_pattern) edgeParts.push("structuring patterns enabled");
  if (edgeParts.length > 0) {
    assumptions.push(`Edge cases: ${edgeParts.join(", ")}`);
  } else {
    assumptions.push("Edge cases: none enabled");
  }

  // History window
  assumptions.push(
    `History window: ${config.history_months} months through ${config.as_of_date}`
  );
}

// ── Main extraction function ────────────────────────────────────────────────

export function normalizeAndValidate(
  rawModelJson: string,
  priorConfig?: Config,
  originalDescription?: string
): ExtractionResult {
  const assumptions: string[] = [];
  const clarifications: string[] = [];
  const warnings: string[] = [];

  // Step 1: Parse JSON
  let parsed: Record<string, unknown>;
  try {
    const repaired = repairJson(rawModelJson);
    parsed = JSON.parse(repaired);
  } catch {
    return {
      status: "error",
      config: null,
      assumptions: [],
      clarifications: [],
      warnings: [],
      error: "Could not parse the model's response as JSON. The model may have returned malformed output.",
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      status: "error",
      config: null,
      assumptions: [],
      clarifications: [],
      warnings: [],
      error: "Model response was not a JSON object.",
    };
  }

  // FIX 4b: Check for contradiction_note from the model
  if (
    typeof parsed.contradiction_note === "string" &&
    parsed.contradiction_note.length > 0
  ) {
    clarifications.push(
      `Your description contains a contradiction: ${parsed.contradiction_note} Please clarify and resubmit.`
    );
    return {
      status: "needs_clarification",
      config: null,
      assumptions,
      clarifications,
      warnings,
    };
  }

  // Step 2: Critical field check — products_in_scope is non-negotiable
  if (
    !parsed.products_in_scope ||
    !Array.isArray(parsed.products_in_scope) ||
    parsed.products_in_scope.length === 0
  ) {
    clarifications.push(
      "No products (account types) were specified. Which account types does this institution offer? " +
      "For example: checking accounts, savings accounts, money market accounts, CDs. " +
      "Please describe at least one product with an approximate number of accounts and balance range."
    );
    return {
      status: "needs_clarification",
      config: null,
      assumptions,
      clarifications,
      warnings,
    };
  }

  // Step 3: Check for contradictions in products
  const products = parsed.products_in_scope as Array<Record<string, unknown>>;
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    if (p.type === "CD" && !p.term_months) {
      clarifications.push(
        `Product #${i + 1} is a CD but no term length was specified. How many months is the CD term (e.g. 6, 12, 24)?`
      );
    }
    if (p.type !== "CHK" && p.overdraft_allowed_pct !== undefined) {
      delete p.overdraft_allowed_pct;
      assumptions.push(`Removed overdraft_allowed_pct from product #${i + 1} (${p.type}) — only valid on CHK`);
    }
  }

  if (clarifications.length > 0) {
    return {
      status: "needs_clarification",
      config: null,
      assumptions,
      clarifications,
      warnings,
    };
  }

  // as_of_date: honor ONLY if the user's original description contains a date signal
  // (prevents Gemini's hallucinated "today" from producing stale data)
  const today = new Date().toISOString().slice(0, 10);
  const rawDate = typeof parsed.as_of_date === "string" ? parsed.as_of_date : "";
  const validDatePattern = /^\d{4}-\d{2}-\d{2}$/;
  const descHasDateSignal = originalDescription
    ? /\b(20\d{2}|19\d{2}|january|february|march|april|may|june|july|august|september|october|november|december|year[- ]end|quarter[- ]end|as\s+of)\b/i.test(originalDescription)
    : false;

  if (
    descHasDateSignal &&
    rawDate &&
    validDatePattern.test(rawDate) &&
    rawDate <= today
  ) {
    // User explicitly mentioned a date and model returned a valid past date — honor it
    assumptions.push(`As-of date set to ${rawDate} per your description.`);
  } else {
    parsed.as_of_date = today;
    assumptions.push(`Dataset "as of" date set to today, ${today}.`);
  }

  // Step 4: Apply defaults for non-critical missing fields
  if (!parsed.history_months) {
    parsed.history_months = DEFAULTS.history_months.value;
    assumptions.push(DEFAULTS.history_months.label);
  }

  if (!parsed.txn_profile) {
    parsed.txn_profile = DEFAULTS.txn_profile.value;
    assumptions.push(DEFAULTS.txn_profile.label);
  } else {
    const tp = parsed.txn_profile as Record<string, unknown>;
    if (!tp.avg_txns_per_account_per_month) {
      tp.avg_txns_per_account_per_month = 12;
      assumptions.push("avg_txns_per_account_per_month defaulted to 12");
    }
    if (!tp.mix) {
      tp.mix = (DEFAULTS.txn_profile.value as Record<string, unknown>).mix;
      assumptions.push("txn_profile.mix defaulted to a typical community-bank split");
    }
  }

  if (!parsed.edge_flags) {
    parsed.edge_flags = DEFAULTS.edge_flags.value;
    assumptions.push(DEFAULTS.edge_flags.label);
  }

  if (!parsed.size_guard) {
    parsed.size_guard = DEFAULTS.size_guard.value;
    assumptions.push(DEFAULTS.size_guard.label);
  }

  // Merge with prior config if provided (for refinement loop)
  if (priorConfig) {
    if (!parsed.institution && priorConfig.institution) {
      parsed.institution = priorConfig.institution;
      assumptions.push("Institution carried forward from previous config");
    }
  }

  // FIX 2: Renormalize mix before Zod validation
  tryRenormalizeMix(parsed, assumptions);

  // Step 5: Zod parse
  const result = ConfigSchema.safeParse(parsed);

  if (!result.success) {
    for (const issue of result.error.issues) {
      clarifications.push(zodIssueToClarification(issue as { path: (string | number)[]; message: string }));
    }
    return {
      status: "needs_clarification",
      config: null,
      assumptions,
      clarifications,
      warnings,
    };
  }

  const config = result.data;

  // Step 6: Warnings about size_guard
  const totalAccounts = config.products_in_scope.reduce((s, p) => s + p.num_accounts, 0);
  if (totalAccounts > config.size_guard.max_accounts) {
    warnings.push(
      `Requested ${totalAccounts} accounts but size_guard.max_accounts is ${config.size_guard.max_accounts}. ` +
      `Output will be capped at ${config.size_guard.max_accounts} accounts.`
    );
  }

  const estTxns = totalAccounts * config.txn_profile.avg_txns_per_account_per_month * config.history_months;
  if (estTxns > config.size_guard.max_transactions) {
    warnings.push(
      `Estimated ~${Math.round(estTxns)} transactions but size_guard.max_transactions is ${config.size_guard.max_transactions}. ` +
      `Output will be capped.`
    );
  }

  // FIX 1: Summarize material inferences the AI made
  summarizeMaterialInferences(config, assumptions);

  return {
    status: "ready",
    config,
    assumptions,
    clarifications,
    warnings,
  };
}
