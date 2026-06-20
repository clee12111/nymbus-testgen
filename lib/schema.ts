import { z } from "zod";

// ── Enums ──────────────────────────────────────────────────────────────────────

export const AccountType = z.enum(["CHK", "SAV", "MMA", "CD"]);
export type AccountType = z.infer<typeof AccountType>;

export const TransactionType = z.enum([
  "DEP",
  "WDL",
  "ACH_CR",
  "ACH_DR",
  "CHK_PAID",
  "XFER",
  "FEE",
  "INT",
]);
export type TransactionType = z.infer<typeof TransactionType>;

export const InstitutionType = z.enum(["bank", "credit_union"]);

export const AccountStatus = z.enum(["active", "dormant", "closed"]);

// ── Legal transaction/account pairs (from SCHEMA.md) ──────────────────────────

export const LEGAL_TXN_PAIRS: Record<TransactionType, AccountType[]> = {
  DEP: ["CHK", "SAV", "MMA"],
  WDL: ["CHK", "SAV", "MMA"],
  ACH_CR: ["CHK", "SAV", "MMA"],
  ACH_DR: ["CHK", "SAV", "MMA"],
  CHK_PAID: ["CHK"],
  XFER: ["CHK", "SAV", "MMA"],
  FEE: ["CHK", "SAV", "MMA", "CD"],
  INT: ["CHK", "SAV", "MMA", "CD"],
};

// Txn types that can overdraw (CHK only)
export const CAN_OVERDRAW: TransactionType[] = [
  "WDL",
  "ACH_DR",
  "CHK_PAID",
  "XFER",
];

// ── Config schema ──────────────────────────────────────────────────────────────

const ProductSchema = z
  .object({
    type: AccountType,
    num_accounts: z.number().int().min(1),
    balance_range: z.tuple([z.number().min(0), z.number().min(0)]),
    interest_rate: z.number().min(0).max(1).optional(),
    min_balance: z.number().min(0).default(0),
    overdraft_allowed_pct: z.number().min(0).max(1).optional(),
    term_months: z.number().int().min(1).optional(),
  })
  .refine(
    (p) => p.balance_range[0] <= p.balance_range[1],
    { message: "balance_range min must be ≤ max" }
  )
  .refine(
    (p) => p.type !== "CD" || p.term_months !== undefined,
    { message: "CD products require term_months" }
  )
  .refine(
    (p) => p.type === "CHK" || p.overdraft_allowed_pct === undefined,
    { message: "overdraft_allowed_pct is only valid on CHK" }
  );

const TxnMixSchema = z
  .object({
    DEP: z.number().min(0).max(1),
    WDL: z.number().min(0).max(1),
    ACH_CR: z.number().min(0).max(1),
    ACH_DR: z.number().min(0).max(1),
    CHK_PAID: z.number().min(0).max(1),
    XFER: z.number().min(0).max(1),
    FEE: z.number().min(0).max(1),
    INT: z.number().min(0).max(1),
  })
  .refine(
    (m) => {
      const sum = Object.values(m).reduce((a, b) => a + b, 0);
      return Math.abs(sum - 1.0) <= 0.001;
    },
    { message: "txn_profile.mix must sum to 1.0 (±0.001)" }
  );

export const ConfigSchema = z.object({
  institution: z.object({
    name: z.string().min(1),
    type: InstitutionType,
  }),
  as_of_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  history_months: z.number().int().min(1).max(60),
  products_in_scope: z.array(ProductSchema).min(1),
  txn_profile: z.object({
    avg_txns_per_account_per_month: z.number().min(1),
    mix: TxnMixSchema,
  }),
  edge_flags: z.object({
    dormant_pct: z.number().min(0).max(1).default(0),
    joint_pct: z.number().min(0).max(1).default(0),
    nsf_events: z.number().int().min(0).default(0),
    large_cash_pct: z.number().min(0).max(1).default(0),
    structuring_pattern: z.boolean().default(false),
    closed_pct: z.number().min(0).max(1).default(0),
  }),
  size_guard: z.object({
    max_accounts: z.number().int().min(1),
    max_transactions: z.number().int().min(1),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

// ── Output types ───────────────────────────────────────────────────────────────

export interface Account {
  account_id: string;
  type: AccountType;
  owner_ids: string[];
  open_date: string; // YYYY-MM-DD
  status: "active" | "dormant" | "closed";
  interest_rate?: number;
  min_balance: number;
  overdraft_allowed: boolean;
  term_months?: number;
  maturity_date?: string; // YYYY-MM-DD
  opening_balance: number;
}

export interface Transaction {
  txn_id: string;
  account_id: string;
  type: TransactionType;
  amount: number; // signed: positive = credit, negative = debit
  date: string; // YYYY-MM-DD
  description: string;
  running_balance: number;
  counterparty_txn_id?: string;
  flags: ("CTR" | "NSF" | "OD")[];
}
