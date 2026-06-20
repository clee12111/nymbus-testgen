import type { Config } from "./schema";

/** Minimal config: one CHK product, basic edge flags */
export const minimalConfig: Config = {
  institution: { name: "First Community Bank", type: "bank" },
  as_of_date: "2025-06-15",
  history_months: 3,
  products_in_scope: [
    {
      type: "CHK",
      num_accounts: 5,
      balance_range: [500, 5000],
      min_balance: 0,
      overdraft_allowed_pct: 0.4,
    },
  ],
  txn_profile: {
    avg_txns_per_account_per_month: 10,
    mix: {
      DEP: 0.25,
      WDL: 0.15,
      ACH_CR: 0.20,
      ACH_DR: 0.15,
      CHK_PAID: 0.10,
      XFER: 0.05,
      FEE: 0.05,
      INT: 0.05,
    },
  },
  edge_flags: {
    dormant_pct: 0.1,
    joint_pct: 0.2,
    nsf_events: 3,
    large_cash_pct: 0.05,
    structuring_pattern: false,
    closed_pct: 0.1,
  },
  size_guard: { max_accounts: 20, max_transactions: 500 },
};

/** Maxed edge flags: all edge flags turned up, multi-product */
export const maxedEdgeConfig: Config = {
  institution: { name: "Valley Credit Union", type: "credit_union" },
  as_of_date: "2025-09-30",
  history_months: 6,
  products_in_scope: [
    {
      type: "CHK",
      num_accounts: 10,
      balance_range: [100, 10000],
      interest_rate: 0.005,
      min_balance: 0,
      overdraft_allowed_pct: 0.8,
    },
    {
      type: "SAV",
      num_accounts: 8,
      balance_range: [200, 15000],
      interest_rate: 0.02,
      min_balance: 100,
    },
    {
      type: "MMA",
      num_accounts: 4,
      balance_range: [2500, 50000],
      interest_rate: 0.035,
      min_balance: 2500,
    },
  ],
  txn_profile: {
    avg_txns_per_account_per_month: 15,
    mix: {
      DEP: 0.20,
      WDL: 0.15,
      ACH_CR: 0.15,
      ACH_DR: 0.15,
      CHK_PAID: 0.10,
      XFER: 0.10,
      FEE: 0.05,
      INT: 0.10,
    },
  },
  edge_flags: {
    dormant_pct: 0.3,
    joint_pct: 0.5,
    nsf_events: 10,
    large_cash_pct: 0.15,
    structuring_pattern: true,
    closed_pct: 0.2,
  },
  size_guard: { max_accounts: 50, max_transactions: 2000 },
};

/** CD-heavy config: mostly CDs and savings, few checking */
export const cdHeavyConfig: Config = {
  institution: { name: "Heritage Savings Bank", type: "bank" },
  as_of_date: "2025-12-31",
  history_months: 12,
  products_in_scope: [
    {
      type: "CD",
      num_accounts: 10,
      balance_range: [5000, 100000],
      interest_rate: 0.045,
      min_balance: 1000,
      term_months: 12,
    },
    {
      type: "CD",
      num_accounts: 5,
      balance_range: [10000, 50000],
      interest_rate: 0.05,
      min_balance: 5000,
      term_months: 24,
    },
    {
      type: "SAV",
      num_accounts: 8,
      balance_range: [1000, 20000],
      interest_rate: 0.025,
      min_balance: 500,
    },
    {
      type: "CHK",
      num_accounts: 3,
      balance_range: [500, 5000],
      min_balance: 0,
      overdraft_allowed_pct: 0.3,
    },
  ],
  txn_profile: {
    avg_txns_per_account_per_month: 8,
    mix: {
      DEP: 0.20,
      WDL: 0.10,
      ACH_CR: 0.20,
      ACH_DR: 0.10,
      CHK_PAID: 0.05,
      XFER: 0.10,
      FEE: 0.05,
      INT: 0.20,
    },
  },
  edge_flags: {
    dormant_pct: 0.1,
    joint_pct: 0.3,
    nsf_events: 2,
    large_cash_pct: 0.05,
    structuring_pattern: false,
    closed_pct: 0.05,
  },
  size_guard: { max_accounts: 40, max_transactions: 1500 },
};

export const sampleConfigs = [minimalConfig, maxedEdgeConfig, cdHeavyConfig] as const;
