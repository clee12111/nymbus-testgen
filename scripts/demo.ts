import { generate } from "../lib/generator";
import { ConfigSchema } from "../lib/schema";
import { minimalConfig } from "../lib/sample-configs";

// Validate config through Zod
const config = ConfigSchema.parse(minimalConfig);

console.log("=== Nymbus Test Data Generator — Demo ===\n");
console.log(`Institution: ${config.institution.name} (${config.institution.type})`);
console.log(`As-of date:  ${config.as_of_date}`);
console.log(`History:     ${config.history_months} months\n`);

const { accounts, transactions } = generate(config, 42);

console.log(`Generated ${accounts.length} accounts and ${transactions.length} transactions.\n`);

// Show accounts
console.log("── Accounts ──────────────────────────────────────────────");
console.table(
  accounts.slice(0, 8).map((a) => ({
    ID: a.account_id,
    Type: a.type,
    Status: a.status,
    Owners: a.owner_ids.length,
    "Opening $": a.opening_balance.toFixed(2),
    OD: a.overdraft_allowed ? "Y" : "N",
    Rate: a.interest_rate ? `${(a.interest_rate * 100).toFixed(2)}%` : "—",
  }))
);

// Show first 15 transactions
console.log("\n── Transactions (first 15) ────────────────────────────────");
console.table(
  transactions.slice(0, 15).map((t) => ({
    ID: t.txn_id,
    Account: t.account_id,
    Type: t.type,
    Amount: t.amount.toFixed(2),
    Date: t.date,
    Balance: t.running_balance.toFixed(2),
    Flags: t.flags.length ? t.flags.join(",") : "—",
    Desc: t.description.slice(0, 30),
  }))
);

// Reconciliation check
console.log("\n── Reconciliation check ──────────────────────────────────");
let allReconcile = true;
for (const acct of accounts) {
  const acctTxns = transactions
    .filter((t) => t.account_id === acct.account_id)
    .sort((a, b) => a.date.localeCompare(b.date) || a.txn_id.localeCompare(b.txn_id));
  let bal = acct.opening_balance;
  for (const t of acctTxns) {
    bal = Math.round((bal + t.amount) * 100) / 100;
  }
  const finalBal = acctTxns.length > 0 ? acctTxns[acctTxns.length - 1].running_balance : acct.opening_balance;
  const ok = Math.abs(bal - finalBal) < 0.01;
  if (!ok) {
    console.log(`  ✗ ${acct.account_id}: expected ${bal}, got ${finalBal}`);
    allReconcile = false;
  }
}
if (allReconcile) {
  console.log("  ✓ All accounts reconcile.");
}
