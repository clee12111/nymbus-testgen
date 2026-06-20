import { describe, it, expect } from "vitest";
import { normalizeAndValidate } from "./extract";
import { generate } from "./generator";
import { LEGAL_TXN_PAIRS } from "./schema";
import type { Transaction } from "./schema";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_CONFIG_JSON = JSON.stringify({
  institution: { name: "Riverdale Community Bank", type: "bank" },
  as_of_date: "2025-06-15",
  history_months: 3,
  products_in_scope: [
    {
      type: "CHK",
      num_accounts: 10,
      balance_range: [500, 8000],
      min_balance: 0,
      overdraft_allowed_pct: 0.3,
    },
    {
      type: "SAV",
      num_accounts: 8,
      balance_range: [200, 15000],
      interest_rate: 0.02,
      min_balance: 100,
    },
    {
      type: "CD",
      num_accounts: 3,
      balance_range: [5000, 50000],
      interest_rate: 0.045,
      min_balance: 1000,
      term_months: 12,
    },
  ],
  txn_profile: {
    avg_txns_per_account_per_month: 10,
    mix: {
      DEP: 0.2, WDL: 0.1, ACH_CR: 0.2, ACH_DR: 0.15,
      CHK_PAID: 0.1, XFER: 0.1, FEE: 0.05, INT: 0.1,
    },
  },
  edge_flags: {
    dormant_pct: 0.1, joint_pct: 0.2, nsf_events: 5,
    large_cash_pct: 0.05, structuring_pattern: false, closed_pct: 0.1,
  },
  size_guard: { max_accounts: 30, max_transactions: 1500 },
});

// ── (a) Clean valid config → end-to-end with generator ──────────────────────

describe("extract: valid config → ready + generator accepts", () => {
  it("parses clean JSON and produces a config that generate() accepts", () => {
    const result = normalizeAndValidate(VALID_CONFIG_JSON);

    expect(result.status).toBe("ready");
    expect(result.config).not.toBeNull();
    expect(result.clarifications).toHaveLength(0);
    expect(result.error).toBeUndefined();

    // Feed into generator
    const { accounts, transactions } = generate(result.config!, 42);
    expect(accounts.length).toBeGreaterThan(0);
    expect(transactions.length).toBeGreaterThan(0);

    // Spot-check key invariants: reconciliation + legality
    for (const acct of accounts) {
      const acctTxns = transactions
        .filter((t) => t.account_id === acct.account_id)
        .sort((a, b) => a.date.localeCompare(b.date) || a.txn_id.localeCompare(b.txn_id));
      let bal = acct.opening_balance;
      for (const t of acctTxns) {
        bal = Math.round((bal + t.amount) * 100) / 100;
        expect(t.running_balance).toBeCloseTo(bal, 2);
      }
    }

    for (const t of transactions) {
      const acct = accounts.find((a) => a.account_id === t.account_id)!;
      expect(LEGAL_TXN_PAIRS[t.type]).toContain(acct.type);
    }
  });
});

// ── (b) Malformed JSON / code-fenced ────────────────────────────────────────

describe("extract: malformed JSON repair", () => {
  it("strips markdown code fences and parses", () => {
    const fenced = "```json\n" + VALID_CONFIG_JSON + "\n```";
    const result = normalizeAndValidate(fenced);
    expect(result.status).toBe("ready");
    expect(result.config).not.toBeNull();
  });

  it("strips leading prose before JSON", () => {
    const withProse = "Here is the config:\n" + VALID_CONFIG_JSON;
    const result = normalizeAndValidate(withProse);
    expect(result.status).toBe("ready");
    expect(result.config).not.toBeNull();
  });

  it("handles trailing commas gracefully", () => {
    const withTrailing = VALID_CONFIG_JSON.replace(
      '"closed_pct": 0.1',
      '"closed_pct": 0.1,'
    );
    const result = normalizeAndValidate(withTrailing);
    expect(result.status).toBe("ready");
  });

  it("returns error for completely unparseable garbage", () => {
    const result = normalizeAndValidate("This is not JSON at all, just random text!");
    expect(result.status).toBe("error");
    expect(result.error).toBeDefined();
    expect(result.config).toBeNull();
  });

  it("returns error for empty string", () => {
    const result = normalizeAndValidate("");
    expect(result.status).toBe("error");
  });
});

// ── (c) Illegal enum / out-of-range / mix ≠ 1.0 ────────────────────────────

describe("extract: validation errors → clarifications", () => {
  it("rejects illegal account type enum", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.products_in_scope[0].type = "LOAN";
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.length).toBeGreaterThan(0);
    expect(result.config).toBeNull();
  });

  it("rejects illegal institution type", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.institution.type = "thrift";
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.length).toBeGreaterThan(0);
  });

  it("rejects mix that doesn't sum to 1.0", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.txn_profile.mix.DEP = 0.5; // now sums to 1.3
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.some((c) => c.includes("100%") || c.includes("mix"))).toBe(true);
  });

  it("rejects negative num_accounts", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.products_in_scope[0].num_accounts = -1;
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("needs_clarification");
  });

  it("rejects balance_range where min > max", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.products_in_scope[0].balance_range = [9000, 500];
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.some((c) => c.toLowerCase().includes("balance"))).toBe(true);
  });
});

// ── (d) Underspecified (no products) → needs_clarification ──────────────────

describe("extract: underspecified input", () => {
  it("requires products_in_scope — returns needs_clarification if missing", () => {
    const noProducts = JSON.stringify({
      institution: { name: "Test Bank", type: "bank" },
      as_of_date: "2025-06-15",
      history_months: 3,
    });
    const result = normalizeAndValidate(noProducts);
    expect(result.status).toBe("needs_clarification");
    expect(result.config).toBeNull();
    expect(result.clarifications.some((c) => c.toLowerCase().includes("product") || c.toLowerCase().includes("account"))).toBe(true);
  });

  it("requires products_in_scope — returns needs_clarification if empty array", () => {
    const emptyProducts = JSON.stringify({
      institution: { name: "Test Bank", type: "bank" },
      products_in_scope: [],
    });
    const result = normalizeAndValidate(emptyProducts);
    expect(result.status).toBe("needs_clarification");
    expect(result.config).toBeNull();
  });

  it("asks for CD term_months when missing", () => {
    const cdNoTerm = JSON.stringify({
      institution: { name: "Test Bank", type: "bank" },
      products_in_scope: [
        { type: "CD", num_accounts: 5, balance_range: [5000, 50000], interest_rate: 0.04, min_balance: 1000 },
      ],
    });
    const result = normalizeAndValidate(cdNoTerm);
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.some((c) => c.toLowerCase().includes("cd") || c.toLowerCase().includes("term"))).toBe(true);
  });
});

// ── (e) Minor gaps → defaults applied + listed in assumptions ───────────────

describe("extract: minor gaps → defaults + assumptions", () => {
  it("defaults as_of_date to today when missing", () => {
    const noDate = JSON.parse(VALID_CONFIG_JSON);
    delete noDate.as_of_date;
    const result = normalizeAndValidate(JSON.stringify(noDate));
    expect(result.status).toBe("ready");
    expect(result.config).not.toBeNull();
    const today = new Date().toISOString().slice(0, 10);
    expect(result.config!.as_of_date).toBe(today);
    expect(result.assumptions.some((a) => a.includes("today"))).toBe(true);
  });

  it("defaults history_months when missing", () => {
    const noHistory = JSON.parse(VALID_CONFIG_JSON);
    delete noHistory.history_months;
    const result = normalizeAndValidate(JSON.stringify(noHistory));
    expect(result.status).toBe("ready");
    expect(result.config!.history_months).toBe(3);
    expect(result.assumptions.some((a) => a.includes("history_months"))).toBe(true);
  });

  it("defaults txn_profile when missing", () => {
    const noTxn = JSON.parse(VALID_CONFIG_JSON);
    delete noTxn.txn_profile;
    const result = normalizeAndValidate(JSON.stringify(noTxn));
    expect(result.status).toBe("ready");
    expect(result.config!.txn_profile).toBeDefined();
    expect(result.assumptions.some((a) => a.includes("txn_profile"))).toBe(true);
  });

  it("defaults edge_flags when missing", () => {
    const noEdge = JSON.parse(VALID_CONFIG_JSON);
    delete noEdge.edge_flags;
    const result = normalizeAndValidate(JSON.stringify(noEdge));
    expect(result.status).toBe("ready");
    expect(result.config!.edge_flags).toBeDefined();
    expect(result.assumptions.some((a) => a.includes("edge_flags"))).toBe(true);
  });

  it("defaults size_guard when missing", () => {
    const noGuard = JSON.parse(VALID_CONFIG_JSON);
    delete noGuard.size_guard;
    const result = normalizeAndValidate(JSON.stringify(noGuard));
    expect(result.status).toBe("ready");
    expect(result.config!.size_guard).toBeDefined();
    expect(result.assumptions.some((a) => a.includes("size_guard"))).toBe(true);
  });

  it("defaults multiple fields at once and lists all in assumptions", () => {
    const minimal = JSON.stringify({
      institution: { name: "Tiny Bank", type: "bank" },
      products_in_scope: [
        { type: "CHK", num_accounts: 5, balance_range: [500, 5000] },
      ],
    });
    const result = normalizeAndValidate(minimal);
    expect(result.status).toBe("ready");
    // Should have assumptions for as_of_date, history_months, txn_profile, edge_flags, size_guard
    expect(result.assumptions.length).toBeGreaterThanOrEqual(4);
    expect(result.config).not.toBeNull();

    // And the config should feed generator successfully
    const { accounts, transactions } = generate(result.config!, 99);
    expect(accounts.length).toBeGreaterThan(0);
    expect(transactions.length).toBeGreaterThan(0);
  });

  it("auto-removes overdraft_allowed_pct from non-CHK and records assumption", () => {
    const bad = JSON.parse(VALID_CONFIG_JSON);
    bad.products_in_scope[1].overdraft_allowed_pct = 0.5; // SAV — invalid
    const result = normalizeAndValidate(JSON.stringify(bad));
    expect(result.status).toBe("ready");
    expect(result.assumptions.some((a) => a.includes("overdraft_allowed_pct"))).toBe(true);
  });
});

// ── Warnings ─────────────────────────────────────────────────────────────────

describe("extract: size_guard warnings", () => {
  it("warns when total accounts exceed max_accounts", () => {
    const big = JSON.parse(VALID_CONFIG_JSON);
    big.size_guard.max_accounts = 5; // 10+8+3 = 21 > 5
    const result = normalizeAndValidate(JSON.stringify(big));
    expect(result.status).toBe("ready");
    expect(result.warnings.some((w) => w.includes("capped"))).toBe(true);
  });
});

// ── FIX 2: Mix renormalization ──────────────────────────────────────────────

describe("extract: mix renormalization (FIX 2)", () => {
  it("renormalizes mix summing to 0.97 → ready with assumption", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    // Original sum = 1.0; reduce DEP from 0.2 to 0.17 → sum = 0.97
    cfg.txn_profile.mix.DEP = 0.17;
    const result = normalizeAndValidate(JSON.stringify(cfg));
    expect(result.status).toBe("ready");
    expect(result.config).not.toBeNull();
    expect(result.clarifications).toHaveLength(0);
    expect(result.assumptions.some((a) => a.toLowerCase().includes("normalized") || a.toLowerCase().includes("mix"))).toBe(true);

    // Verify the mix actually sums to 1.0 now
    const mix = result.config!.txn_profile.mix;
    const sum = Object.values(mix).reduce((s, v) => s + v, 0);
    expect(Math.abs(sum - 1.0)).toBeLessThan(0.002);
  });

  it("rejects mix summing to 0.5 (wildly off) as clarification", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    // Halve all values → sum ≈ 0.5
    for (const k of Object.keys(cfg.txn_profile.mix)) {
      cfg.txn_profile.mix[k] *= 0.5;
    }
    const result = normalizeAndValidate(JSON.stringify(cfg));
    expect(result.status).toBe("needs_clarification");
    expect(result.clarifications.some((c) => c.includes("100%") || c.includes("mix"))).toBe(true);
  });
});

// ── as_of_date: description-aware handling ──────────────────────────────────

describe("extract: as_of_date description-aware handling", () => {
  it("no date in description + model returns past date → falls back to today", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    cfg.as_of_date = "2023-10-27"; // model hallucinated "today"
    const result = normalizeAndValidate(
      JSON.stringify(cfg), undefined,
      "a small CU, mostly share drafts and a few CDs"
    );
    expect(result.status).toBe("ready");
    const today = new Date().toISOString().slice(0, 10);
    expect(result.config!.as_of_date).toBe(today);
    expect(result.assumptions.some((a) => a.includes("today"))).toBe(true);
  });

  it("description 'as of December 2024' + model returns matching date → honored", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    cfg.as_of_date = "2024-12-31";
    const result = normalizeAndValidate(
      JSON.stringify(cfg), undefined,
      "Generate test data as of December 2024 for a bank with checking and savings"
    );
    expect(result.status).toBe("ready");
    expect(result.config!.as_of_date).toBe("2024-12-31");
    expect(result.assumptions.some((a) => a.includes("per your description"))).toBe(true);
  });

  it("future date → falls back to today regardless of description", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    cfg.as_of_date = "2099-12-31";
    const result = normalizeAndValidate(
      JSON.stringify(cfg), undefined,
      "data as of 2099"
    );
    expect(result.status).toBe("ready");
    const today = new Date().toISOString().slice(0, 10);
    expect(result.config!.as_of_date).toBe(today);
    expect(result.assumptions.some((a) => a.includes("today"))).toBe(true);
  });

  it("no description passed → falls back to today", () => {
    const cfg = JSON.parse(VALID_CONFIG_JSON);
    cfg.as_of_date = "2023-06-15";
    const result = normalizeAndValidate(JSON.stringify(cfg));
    expect(result.status).toBe("ready");
    const today = new Date().toISOString().slice(0, 10);
    expect(result.config!.as_of_date).toBe(today);
  });
});

// ── FIX 1: Material inference summary ───────────────────────────────────────

describe("extract: material inference assumptions (FIX 1)", () => {
  it("includes product, mix, edge-flag, and history assumptions on a ready config", () => {
    const result = normalizeAndValidate(VALID_CONFIG_JSON);
    expect(result.status).toBe("ready");

    // Should mention product details (Checking, Savings, CD)
    expect(result.assumptions.some((a) => a.includes("Checking"))).toBe(true);
    expect(result.assumptions.some((a) => a.includes("Savings"))).toBe(true);
    expect(result.assumptions.some((a) => a.includes("CD"))).toBe(true);

    // Should mention transaction mix
    expect(result.assumptions.some((a) => a.includes("Transaction mix"))).toBe(true);

    // Should mention edge cases
    expect(result.assumptions.some((a) => a.includes("Edge cases"))).toBe(true);

    // Should mention history window
    expect(result.assumptions.some((a) => a.includes("History window"))).toBe(true);

    // Should have a healthy number of assumptions
    expect(result.assumptions.length).toBeGreaterThanOrEqual(6);
  });
});

// ── FIX 4: Contradiction detection ──────────────────────────────────────────

describe("extract: contradiction detection (FIX 4)", () => {
  it("surfaces contradiction_note as needs_clarification", () => {
    const input = JSON.stringify({
      products_in_scope: [],
      contradiction_note: "You said no overdraft but also requested overdraft fees.",
    });
    const result = normalizeAndValidate(input);
    expect(result.status).toBe("needs_clarification");
    expect(result.config).toBeNull();
    expect(result.clarifications.some((c) => c.includes("contradiction"))).toBe(true);
    expect(result.clarifications.some((c) => c.includes("overdraft"))).toBe(true);
  });
});
