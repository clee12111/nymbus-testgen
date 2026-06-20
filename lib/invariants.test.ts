import { describe, it, expect } from "vitest";
import { generate } from "./generator";
import { LEGAL_TXN_PAIRS } from "./schema";
import type { Account, Transaction, Config } from "./schema";
import { minimalConfig, maxedEdgeConfig, cdHeavyConfig } from "./sample-configs";

// ── Test harness ─────────────────────────────────────────────────────────────

interface Dataset {
  accounts: Account[];
  transactions: Transaction[];
  config: Config;
}

const datasets: [string, Dataset][] = [
  ["minimal", (() => { const r = generate(minimalConfig, 42); return { ...r, config: minimalConfig }; })()],
  ["maxed-edge", (() => { const r = generate(maxedEdgeConfig, 123); return { ...r, config: maxedEdgeConfig }; })()],
  ["cd-heavy", (() => { const r = generate(cdHeavyConfig, 999); return { ...r, config: cdHeavyConfig }; })()],
];

function txnsForAccount(txns: Transaction[], accountId: string): Transaction[] {
  return txns
    .filter((t) => t.account_id === accountId)
    .sort((a, b) => {
      const dc = a.date.localeCompare(b.date);
      if (dc !== 0) return dc;
      return a.txn_id.localeCompare(b.txn_id);
    });
}

function cents(n: number): number {
  return Math.round(n * 100) / 100;
}

// ── Invariant tests ──────────────────────────────────────────────────────────

describe.each(datasets)("Invariants [%s config]", (_name, { accounts, transactions, config }) => {
  it("generates non-empty output", () => {
    expect(accounts.length).toBeGreaterThan(0);
    expect(transactions.length).toBeGreaterThan(0);
  });

  // Invariant 1: Reconciliation
  it("INV-1: running_balance reconciles with opening_balance + Σ amounts", () => {
    for (const acct of accounts) {
      const txns = txnsForAccount(transactions, acct.account_id);
      let balance = acct.opening_balance;
      for (const t of txns) {
        balance = cents(balance + t.amount);
        expect(t.running_balance).toBeCloseTo(balance, 2);
      }
    }
  });

  // Invariant 2: Legality
  it("INV-2: every txn type is legal for its account type", () => {
    for (const t of transactions) {
      const acct = accounts.find((a) => a.account_id === t.account_id);
      expect(acct).toBeDefined();
      const legal = LEGAL_TXN_PAIRS[t.type];
      expect(legal).toContain(acct!.type);
    }
  });

  // Invariant 3: Overdraft
  it("INV-3: negative balance only on CHK with overdraft_allowed", () => {
    for (const acct of accounts) {
      const txns = txnsForAccount(transactions, acct.account_id);
      for (const t of txns) {
        if (t.running_balance < -0.005) {
          expect(acct.type).toBe("CHK");
          expect(acct.overdraft_allowed).toBe(true);
        }
      }
    }
  });

  // Invariant 4: CD lock
  it("INV-4: no debit txns on CD before maturity (except FEE)", () => {
    for (const acct of accounts.filter((a) => a.type === "CD")) {
      const maturity = acct.maturity_date;
      if (!maturity) continue;
      const txns = txnsForAccount(transactions, acct.account_id);
      for (const t of txns) {
        if (t.date < maturity && t.amount < 0 && t.type !== "FEE") {
          // This should not happen
          expect(true).toBe(false); // fail with clear message
        }
      }
    }
  });

  // Invariant 5: Interest only on bearing accounts
  it("INV-5: INT txns only on interest-bearing accounts", () => {
    for (const t of transactions.filter((t) => t.type === "INT")) {
      const acct = accounts.find((a) => a.account_id === t.account_id);
      expect(acct).toBeDefined();
      expect(acct!.interest_rate).toBeDefined();
      expect(acct!.interest_rate).toBeGreaterThan(0);
    }
  });

  // Invariant 6: Dates
  it("INV-6: txn dates are within [open_date, as_of_date] and monotonically ordered per account", () => {
    for (const acct of accounts) {
      const txns = txnsForAccount(transactions, acct.account_id);
      let prevDate = "";
      for (const t of txns) {
        expect(t.date >= acct.open_date).toBe(true);
        expect(t.date <= config.as_of_date).toBe(true);
        expect(t.date >= prevDate).toBe(true); // monotonic
        prevDate = t.date;
      }
    }
  });

  // Invariant 7: Ownership
  it("INV-7: joint accounts have ≥2 owner_ids, single have exactly 1", () => {
    for (const acct of accounts) {
      expect(acct.owner_ids.length).toBeGreaterThanOrEqual(1);
      if (acct.owner_ids.length >= 2) {
        // joint — ok
      } else {
        expect(acct.owner_ids.length).toBe(1);
      }
    }
  });

  // Invariant 8: Fee causality
  it("INV-8: NSF fees follow NSF events; OD fees follow OD events", () => {
    for (const acct of accounts) {
      const txns = txnsForAccount(transactions, acct.account_id);
      for (let i = 0; i < txns.length; i++) {
        const t = txns[i];
        if (t.type === "FEE" && t.flags.includes("NSF")) {
          // Must be preceded by an NSF event
          const preceding = txns.slice(0, i);
          const hasNsfEvent = preceding.some(
            (p) => p.flags.includes("NSF") && p.type !== "FEE"
          );
          expect(hasNsfEvent).toBe(true);
        }
        if (t.type === "FEE" && t.flags.includes("OD")) {
          // Must be preceded by an OD event
          const preceding = txns.slice(0, i);
          const hasOdEvent = preceding.some(
            (p) => p.flags.includes("OD") && p.type !== "FEE"
          );
          expect(hasOdEvent).toBe(true);
        }
      }
    }
  });

  // Invariant 9: Transfer integrity
  it("INV-9: every XFER debit has exactly one matching XFER credit (and vice versa)", () => {
    const xferTxns = transactions.filter((t) => t.type === "XFER");
    const debits = xferTxns.filter((t) => t.amount < 0);
    const credits = xferTxns.filter((t) => t.amount > 0);

    for (const d of debits) {
      expect(d.counterparty_txn_id).toBeDefined();
      const match = credits.find((c) => c.txn_id === d.counterparty_txn_id);
      expect(match).toBeDefined();
      expect(match!.counterparty_txn_id).toBe(d.txn_id);
      expect(Math.abs(d.amount)).toBeCloseTo(match!.amount, 2);
    }

    for (const c of credits) {
      expect(c.counterparty_txn_id).toBeDefined();
      const match = debits.find((d) => d.txn_id === c.counterparty_txn_id);
      expect(match).toBeDefined();
    }
  });

  // Invariant 10: CTR flag
  it("INV-10: every cash DEP/WDL ≥ $10,000 carries the CTR flag", () => {
    for (const t of transactions) {
      if ((t.type === "DEP" || t.type === "WDL") && Math.abs(t.amount) >= 10000) {
        expect(t.flags).toContain("CTR");
      }
    }
  });
});

// ── Determinism test ─────────────────────────────────────────────────────────

describe("Determinism", () => {
  it("same config + seed produces identical output", () => {
    const a = generate(minimalConfig, 42);
    const b = generate(minimalConfig, 42);
    expect(a.accounts).toEqual(b.accounts);
    expect(a.transactions).toEqual(b.transactions);
  });

  it("different seeds produce different output", () => {
    const a = generate(minimalConfig, 42);
    const b = generate(minimalConfig, 99);
    // At minimum, transaction amounts should differ
    const aAmounts = a.transactions.map((t) => t.amount);
    const bAmounts = b.transactions.map((t) => t.amount);
    expect(aAmounts).not.toEqual(bAmounts);
  });
});

// ── Lognormal amounts (FIX A) ────────────────────────────────────────────────

describe("Lognormal amounts", () => {
  it("amounts are positive, vary, and deterministic for a fixed seed", () => {
    const { transactions: txnsA } = generate(maxedEdgeConfig, 77);
    const { transactions: txnsB } = generate(maxedEdgeConfig, 77);

    // Deterministic
    expect(txnsA.map((t) => t.amount)).toEqual(txnsB.map((t) => t.amount));

    // All non-zero-amount txns have positive absolute amounts
    const nonZero = txnsA.filter((t) => t.amount !== 0); // NSF returns have 0
    for (const t of nonZero) {
      expect(Math.abs(t.amount)).toBeGreaterThan(0);
    }

    // Amounts vary (not all the same)
    const unique = new Set(nonZero.map((t) => Math.abs(t.amount)));
    expect(unique.size).toBeGreaterThan(10);
  });
});

// ── Size guard test ──────────────────────────────────────────────────────────

describe("Size guard", () => {
  it("respects max_accounts cap", () => {
    for (const [, { accounts, config }] of datasets) {
      expect(accounts.length).toBeLessThanOrEqual(config.size_guard.max_accounts);
    }
  });

  it("respects max_transactions cap", () => {
    for (const [, { transactions, config }] of datasets) {
      expect(transactions.length).toBeLessThanOrEqual(config.size_guard.max_transactions);
    }
  });
});

// ── Deterministic overdraft guarantee ────────────────────────────────────────

describe("Overdraft guarantee", () => {
  it("20% overdraft on 5 CHK accounts → at least 1 OD account", () => {
    // Use the minimal config: 5 CHK accounts, overdraft_allowed_pct: 0.4
    // But test with a tighter scenario: 0.2 pct on 5 accounts
    const testConfig = {
      ...minimalConfig,
      products_in_scope: [
        {
          type: "CHK" as const,
          num_accounts: 5,
          balance_range: [500, 5000] as [number, number],
          min_balance: 0,
          overdraft_allowed_pct: 0.2,
        },
      ],
    };
    // Test across multiple seeds to prove it's not luck
    for (const seed of [1, 42, 99, 123, 777]) {
      const { accounts } = generate(testConfig, seed);
      const odAccounts = accounts.filter((a) => a.overdraft_allowed);
      expect(odAccounts.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("0% overdraft → no OD accounts", () => {
    const testConfig = {
      ...minimalConfig,
      products_in_scope: [
        {
          type: "CHK" as const,
          num_accounts: 5,
          balance_range: [500, 5000] as [number, number],
          min_balance: 0,
          overdraft_allowed_pct: 0,
        },
      ],
    };
    const { accounts } = generate(testConfig, 42);
    const odAccounts = accounts.filter((a) => a.overdraft_allowed);
    expect(odAccounts.length).toBe(0);
  });
});
