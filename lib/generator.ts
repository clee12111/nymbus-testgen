import type { Config, Account, Transaction, AccountType, TransactionType } from "./schema";
import { LEGAL_TXN_PAIRS, CAN_OVERDRAW } from "./schema";

// ── Seeded PRNG (mulberry32) ───────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Date helpers ───────────────────────────────────────────────────────────────

function parseDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addMonths(d: Date, n: number): Date {
  const r = new Date(d);
  r.setMonth(r.getMonth() + n);
  return r;
}

function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function randomDateBetween(start: Date, end: Date, rng: () => number): Date {
  const days = daysBetween(start, end);
  if (days <= 0) return new Date(start);
  const offset = Math.floor(rng() * (days + 1));
  const r = new Date(start);
  r.setDate(r.getDate() + offset);
  return r;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function cents(n: number): number {
  return Math.round(n * 100) / 100;
}

// Box-Muller transform → standard normal, using seeded PRNG
function normalRandom(rng: () => number): number {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

// Lognormal amount: most values small, realistic long tail
// mu/sigma tuned per txn type for plausible banking amounts
const TXN_AMOUNT_PARAMS: Record<string, { mu: number; sigma: number; min: number; max: number }> = {
  DEP:      { mu: 5.5, sigma: 1.2, min: 10,  max: 8000  },  // median ~$245
  WDL:      { mu: 4.6, sigma: 1.0, min: 20,  max: 5000  },  // median ~$100
  ACH_CR:   { mu: 7.2, sigma: 0.6, min: 200, max: 12000 },  // payroll-sized, median ~$1340
  ACH_DR:   { mu: 5.0, sigma: 1.1, min: 15,  max: 5000  },  // bill-pay sized, median ~$148
  CHK_PAID: { mu: 5.2, sigma: 1.0, min: 10,  max: 5000  },  // median ~$181
  XFER:     { mu: 5.8, sigma: 1.0, min: 25,  max: 10000 },  // median ~$330
  FEE:      { mu: 3.2, sigma: 0.3, min: 5,   max: 50    },  // tight cluster around $25
  INT:      { mu: 2.0, sigma: 0.8, min: 0.01, max: 500  },  // small, varies by balance
};

function lognormalAmount(txnType: string, rng: () => number): number {
  const params = TXN_AMOUNT_PARAMS[txnType] ?? { mu: 5.0, sigma: 1.0, min: 10, max: 5000 };
  const raw = Math.exp(params.mu + params.sigma * normalRandom(rng));
  return cents(Math.max(params.min, Math.min(params.max, raw)));
}

function pickWeighted(mix: Record<string, number>, rng: () => number): string {
  const r = rng();
  let cum = 0;
  for (const [k, v] of Object.entries(mix)) {
    cum += v;
    if (r <= cum) return k;
  }
  return Object.keys(mix).at(-1)!;
}

let globalOwnerId = 1;

// ── Generator ──────────────────────────────────────────────────────────────────

export function generate(
  config: Config,
  seed: number
): { accounts: Account[]; transactions: Transaction[] } {
  const rng = mulberry32(seed);
  const asOf = parseDate(config.as_of_date);
  const historyStart = addMonths(asOf, -config.history_months);

  const accounts: Account[] = [];
  const transactions: Transaction[] = [];
  let txnCounter = 1;
  globalOwnerId = 1;

  // ── Build accounts per product ─────────────────────────────────────────────

  for (const product of config.products_in_scope) {
    const count = Math.min(product.num_accounts, config.size_guard.max_accounts - accounts.length);
    if (count <= 0) continue;

    // Pre-compute which accounts get overdraft (deterministic, guarantees ≥1 when pct > 0)
    const odPct = product.type === "CHK" ? (product.overdraft_allowed_pct ?? 0) : 0;
    const odCount = odPct > 0 ? Math.max(1, Math.round(odPct * count)) : 0;
    // Build a shuffled index array to pick which accounts get OD
    const odIndices = new Set<number>();
    if (odCount > 0) {
      const indices = Array.from({ length: count }, (_, i) => i);
      // Fisher-Yates shuffle with seeded PRNG
      for (let j = indices.length - 1; j > 0; j--) {
        const k = Math.floor(rng() * (j + 1));
        [indices[j], indices[k]] = [indices[k], indices[j]];
      }
      for (let j = 0; j < odCount; j++) odIndices.add(indices[j]);
    }

    for (let i = 0; i < count; i++) {
      if (accounts.length >= config.size_guard.max_accounts) break;

      const isJoint = rng() < config.edge_flags.joint_pct;
      const ownerCount = isJoint ? 2 + Math.floor(rng() * 2) : 1;
      const ownerIds: string[] = [];
      for (let o = 0; o < ownerCount; o++) {
        ownerIds.push(`OWN-${String(globalOwnerId++).padStart(4, "0")}`);
      }

      const isClosed = rng() < config.edge_flags.closed_pct;
      const isDormant = !isClosed && rng() < config.edge_flags.dormant_pct;
      const status: Account["status"] = isClosed ? "closed" : isDormant ? "dormant" : "active";

      const earliestOpen = addMonths(historyStart, -12);
      const latestOpen = addMonths(historyStart, 1);
      const openDate = randomDateBetween(earliestOpen, latestOpen > asOf ? asOf : latestOpen, rng);

      const [minBal, maxBal] = product.balance_range;
      const openingBalance = cents(minBal + rng() * (maxBal - minBal));

      const overdraftAllowed = odIndices.has(i);

      const termMonths = product.type === "CD" ? product.term_months! : undefined;
      const maturityDate =
        product.type === "CD" && termMonths ? fmtDate(addMonths(openDate, termMonths)) : undefined;

      const interestRate =
        product.type === "SAV" || product.type === "MMA" || product.type === "CD"
          ? product.interest_rate ?? 0.01
          : product.type === "CHK" && product.interest_rate !== undefined
            ? product.interest_rate
            : undefined;

      accounts.push({
        account_id: `ACCT-${String(accounts.length + 1).padStart(5, "0")}`,
        type: product.type,
        owner_ids: ownerIds,
        open_date: fmtDate(openDate),
        status,
        interest_rate: interestRate,
        min_balance: product.min_balance ?? 0,
        overdraft_allowed: overdraftAllowed,
        term_months: termMonths,
        maturity_date: maturityDate,
        opening_balance: openingBalance,
      });
    }
  }

  // ── Generate transactions per account ──────────────────────────────────────

  // Per-account txn buffers keyed by account_id, so XFER credits can be inserted
  const acctTxnMap = new Map<string, Transaction[]>();
  for (const acct of accounts) {
    acctTxnMap.set(acct.account_id, []);
  }

  let totalTxns = 0;

  for (const acct of accounts) {
    if (acct.status === "closed") continue;

    const acctOpenDate = parseDate(acct.open_date);
    const txnStart = acctOpenDate > historyStart ? acctOpenDate : historyStart;
    const txnEnd = asOf;
    if (txnStart >= txnEnd) continue;

    const months = Math.max(1, daysBetween(txnStart, txnEnd) / 30);
    const targetTxns = Math.round(config.txn_profile.avg_txns_per_account_per_month * months);
    const actualTxns = acct.status === "dormant" ? Math.min(2, targetTxns) : targetTxns;

    const acctTxns = acctTxnMap.get(acct.account_id)!;

    // Filter mix to legal, non-causal txn types
    const legalMix: Record<string, number> = {};
    let legalSum = 0;
    for (const [txnType, weight] of Object.entries(config.txn_profile.mix)) {
      if (LEGAL_TXN_PAIRS[txnType as TransactionType]?.includes(acct.type)) {
        if (txnType === "FEE" || txnType === "INT") continue;
        legalMix[txnType] = weight;
        legalSum += weight;
      }
    }
    if (legalSum > 0) {
      for (const k of Object.keys(legalMix)) legalMix[k] /= legalSum;
    }

    // CD locked before maturity — no regular txns
    const isCDLocked =
      acct.type === "CD" && acct.maturity_date && parseDate(acct.maturity_date) > asOf;

    const txnDates: Date[] = [];
    for (let t = 0; t < (isCDLocked ? 0 : actualTxns); t++) {
      txnDates.push(randomDateBetween(txnStart, txnEnd, rng));
    }
    txnDates.sort((a, b) => a.getTime() - b.getTime());

    // Track running balance for overdraw logic (will be recomputed at end)
    let balance = acct.opening_balance;

    for (const txnDate of txnDates) {
      if (totalTxns >= config.size_guard.max_transactions) break;

      const txnType = pickWeighted(legalMix, rng) as TransactionType;
      if (!txnType) continue;

      const isDebit = ["WDL", "ACH_DR", "CHK_PAID", "XFER"].includes(txnType);
      const baseAmount = lognormalAmount(txnType, rng);
      const isCash = txnType === "DEP" || txnType === "WDL";
      const isLargeCash = isCash && rng() < config.edge_flags.large_cash_pct;
      const cashAmount = isLargeCash ? cents(10000 + rng() * 5000) : baseAmount;
      const isStructuring = isCash && config.edge_flags.structuring_pattern && rng() < 0.05;
      let amount = isStructuring ? cents(9000 + rng() * 999) : cashAmount;
      const dateStr = fmtDate(txnDate);

      // ── XFER: handle specially — need a paired credit leg ──────────────────
      if (txnType === "XFER") {
        // Find a valid target account (different account, open by this date, not closed, accepts XFER)
        const candidates = accounts.filter(
          (a) =>
            a.account_id !== acct.account_id &&
            a.status !== "closed" &&
            LEGAL_TXN_PAIRS.XFER.includes(a.type) &&
            a.open_date <= dateStr
        );
        if (candidates.length === 0) continue; // no valid target, skip this txn

        // Check if debit would overdraw
        if (balance - amount < 0) {
          if (acct.type === "CHK" && acct.overdraft_allowed) {
            // OD allowed — proceed with negative
          } else {
            continue; // can't overdraw, skip
          }
        }

        const target = candidates[Math.floor(rng() * candidates.length) % candidates.length];
        const debitId = `TXN-${String(txnCounter++).padStart(6, "0")}`;
        const creditId = `TXN-${String(txnCounter++).padStart(6, "0")}`;
        const debitAmount = -amount;

        balance = cents(balance + debitAmount);
        const flags: Transaction["flags"] = [];
        if (balance < 0) flags.push("OD");

        acctTxns.push({
          txn_id: debitId,
          account_id: acct.account_id,
          type: "XFER",
          amount: debitAmount,
          date: dateStr,
          description: "Internal transfer out",
          running_balance: 0,
          counterparty_txn_id: creditId,
          flags,
        });
        totalTxns++;

        // OD fee if overdrew
        if (balance < 0 && totalTxns < config.size_guard.max_transactions) {
          balance = cents(balance - 35);
          acctTxns.push({
            txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
            account_id: acct.account_id,
            type: "FEE",
            amount: -35,
            date: dateStr,
            description: "Overdraft fee",
            running_balance: 0,
            flags: ["OD"],
          });
          totalTxns++;
        }

        // Credit leg on target
        const targetTxns = acctTxnMap.get(target.account_id)!;
        targetTxns.push({
          txn_id: creditId,
          account_id: target.account_id,
          type: "XFER",
          amount: amount, // positive
          date: dateStr,
          description: "Internal transfer in",
          running_balance: 0,
          counterparty_txn_id: debitId,
          flags: [],
        });
        totalTxns++;

        continue;
      }

      // ── Non-XFER debit: check overdraw ─────────────────────────────────────
      if (isDebit) {
        if (balance - amount < 0) {
          if (acct.type === "CHK" && acct.overdraft_allowed) {
            amount = -amount;
            balance = cents(balance + amount);
            const txnId = `TXN-${String(txnCounter++).padStart(6, "0")}`;
            const flags: Transaction["flags"] = ["OD"];
            if (isCash && Math.abs(amount) >= 10000) flags.push("CTR");

            acctTxns.push({
              txn_id: txnId,
              account_id: acct.account_id,
              type: txnType,
              amount,
              date: dateStr,
              description: descriptionFor(txnType, rng),
              running_balance: 0,
              flags,
            });
            totalTxns++;

            // OD fee
            if (totalTxns < config.size_guard.max_transactions) {
              balance = cents(balance - 35);
              acctTxns.push({
                txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
                account_id: acct.account_id,
                type: "FEE",
                amount: -35,
                date: dateStr,
                description: "Overdraft fee",
                running_balance: 0,
                flags: ["OD"],
              });
              totalTxns++;
            }
            continue;
          } else if (acct.type === "CHK" && CAN_OVERDRAW.includes(txnType)) {
            // NSF return
            acctTxns.push({
              txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
              account_id: acct.account_id,
              type: txnType,
              amount: 0,
              date: dateStr,
              description: `${descriptionFor(txnType, rng)} [RETURNED - NSF]`,
              running_balance: 0,
              flags: ["NSF"],
            });
            totalTxns++;

            if (totalTxns < config.size_guard.max_transactions) {
              balance = cents(balance - 30);
              acctTxns.push({
                txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
                account_id: acct.account_id,
                type: "FEE",
                amount: -30,
                date: dateStr,
                description: "NSF fee",
                running_balance: 0,
                flags: ["NSF"],
              });
              totalTxns++;
            }
            continue;
          } else {
            // Non-CHK or non-overdrawable: convert to a deposit to keep flow moving
            amount = baseAmount;
          }
        } else {
          amount = -amount;
        }
      }

      // ── Normal credit or adjusted debit ────────────────────────────────────
      balance = cents(balance + amount);
      const flags: Transaction["flags"] = [];
      if (isCash && Math.abs(amount) >= 10000) flags.push("CTR");

      acctTxns.push({
        txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
        account_id: acct.account_id,
        type: txnType,
        amount,
        date: dateStr,
        description: descriptionFor(txnType, rng),
        running_balance: 0,
        flags,
      });
      totalTxns++;
    }

    // ── Interest posting (monthly, for bearing accounts) ──────────────────────
    if (acct.interest_rate && acct.interest_rate > 0) {
      const monthlyRate = acct.interest_rate / 12;
      let intDate = new Date(txnStart);
      intDate.setDate(1);
      intDate = addMonths(intDate, 1);

      while (intDate <= txnEnd) {
        if (totalTxns >= config.size_guard.max_transactions) break;
        const intAmount = cents(Math.max(balance, 0) * monthlyRate);
        if (intAmount > 0) {
          balance = cents(balance + intAmount);
          acctTxns.push({
            txn_id: `TXN-${String(txnCounter++).padStart(6, "0")}`,
            account_id: acct.account_id,
            type: "INT",
            amount: intAmount,
            date: fmtDate(intDate),
            description: "Monthly interest credit",
            running_balance: 0,
            flags: [],
          });
          totalTxns++;
        }
        intDate = addMonths(intDate, 1);
      }
    }
  }

  // ── Sort per-account txns and compute running balances ──────────────────────

  for (const acct of accounts) {
    const txns = acctTxnMap.get(acct.account_id)!;
    txns.sort((a, b) => {
      const dc = a.date.localeCompare(b.date);
      if (dc !== 0) return dc;
      return a.txn_id.localeCompare(b.txn_id);
    });
    let bal = acct.opening_balance;
    for (const t of txns) {
      bal = cents(bal + t.amount);
      t.running_balance = bal;
    }
    transactions.push(...txns);
  }

  // ── Final sort by date ─────────────────────────────────────────────────────

  transactions.sort((a, b) => {
    const dc = a.date.localeCompare(b.date);
    if (dc !== 0) return dc;
    return a.account_id.localeCompare(b.account_id);
  });

  // ── Enforce max_transactions without orphaning XFER pairs ──────────────────

  if (transactions.length > config.size_guard.max_transactions) {
    // Collect all XFER txn IDs that would survive the cut
    const kept = new Set(
      transactions.slice(0, config.size_guard.max_transactions).map((t) => t.txn_id)
    );
    // Find XFER txns whose counterparty would be orphaned
    const toRemove = new Set<string>();
    for (const t of transactions.slice(0, config.size_guard.max_transactions)) {
      if (t.type === "XFER" && t.counterparty_txn_id && !kept.has(t.counterparty_txn_id)) {
        toRemove.add(t.txn_id);
      }
    }
    // Filter out orphaned XFERs, then truncate
    const cleaned = transactions.filter((t) => !toRemove.has(t.txn_id));
    transactions.length = 0;
    transactions.push(...cleaned.slice(0, config.size_guard.max_transactions));

    // Recompute balances for affected accounts
    const affected = new Set<string>();
    for (const id of toRemove) {
      const t = cleaned.find((tx) => tx.txn_id === id);
      if (t) affected.add(t.account_id);
    }
    for (const acctId of affected) {
      recomputeBalances(transactions, acctId, accounts);
    }
  }

  return { accounts, transactions };
}

// ── Internal helpers ─────────────────────────────────────────────────────────

function recomputeBalances(
  transactions: Transaction[],
  accountId: string,
  accounts: Account[]
): void {
  const acct = accounts.find((a) => a.account_id === accountId);
  if (!acct) return;
  const acctTxns = transactions
    .filter((t) => t.account_id === accountId)
    .sort((a, b) => {
      const dc = a.date.localeCompare(b.date);
      if (dc !== 0) return dc;
      return a.txn_id.localeCompare(b.txn_id);
    });
  let bal = acct.opening_balance;
  for (const t of acctTxns) {
    bal = cents(bal + t.amount);
    t.running_balance = bal;
  }
}

function descriptionFor(type: TransactionType, rng: () => number): string {
  const descs: Record<string, string[]> = {
    DEP: ["Branch deposit", "ATM deposit", "Cash deposit", "Check deposit"],
    WDL: ["ATM withdrawal", "Cash withdrawal", "Branch withdrawal"],
    ACH_CR: ["Payroll deposit", "Direct deposit", "ACH credit - employer", "Social Security"],
    ACH_DR: ["Bill payment - electric", "Bill payment - internet", "Insurance premium", "Loan payment"],
    CHK_PAID: ["Check #1001", "Check #1042", "Check #1087", "Check #1123"],
    XFER: ["Internal transfer"],
    FEE: ["Monthly maintenance fee", "Service charge"],
    INT: ["Monthly interest credit"],
  };
  const opts = descs[type] ?? ["Transaction"];
  return opts[Math.floor(rng() * opts.length)];
}
