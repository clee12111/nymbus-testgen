# Test-Data Domain Schema (v1 — bounded, defensible)

> The fixed, human-authored domain model the whole tool hangs on. Gemini does NOT invent this — it
> reads the consultant's plain English and produces a **config instance constrained to this schema**.
> Zod validates that instance; the deterministic generator emits rows that satisfy the **invariants**
> at the bottom. Bounded on purpose: enough to be realistic for a community bank / credit union,
> small enough to build and test in 3–6h. Everything here is a reasonable made-up assumption — no
> Nymbus access.

## Institution
- `name`: string
- `type`: `bank` | `credit_union` — only changes **terminology** in output labels (see mapping), not
  the data model. Credit-union mapping: checking→"share draft", savings→"share/share savings",
  CD→"share certificate", customer→"member".

## Account types (4)

| Type | Code | Interest-bearing | Overdraft-eligible | Has term/maturity | Withdrawal limit | Notes |
|------|------|------------------|--------------------|-------------------|------------------|-------|
| Checking (DDA) | `CHK` | optional | yes | no | none | everyday transactional account |
| Savings | `SAV` | yes | no | no | none (Reg D cap suspended 2020) | |
| Money Market | `MMA` | yes | no | no | none (Reg D cap suspended 2020) | higher min balance / tiered rate |
| Certificate of Deposit | `CD` | yes | no | yes | no withdrawals before maturity | term in months; early-withdrawal penalty edge |

Per-account properties: `account_id`, `type`, `owner_ids[]`, `open_date`, `status`
(`active`|`dormant`|`closed`), `interest_rate` (if bearing), `min_balance`, `overdraft_allowed` (CHK
only), `term_months` + `maturity_date` (CD only), `opening_balance`.

## Transaction types (8)

| Type | Code | Direction | Legal on | Can overdraw? | Triggers |
|------|------|-----------|----------|---------------|----------|
| Deposit (cash/check) | `DEP` | credit | CHK, SAV, MMA | — | CTR flag if cash ≥ $10,000 |
| Withdrawal (cash) | `WDL` | debit | CHK, SAV, MMA | CHK only | CTR flag if cash ≥ $10,000 |
| ACH credit (e.g. payroll) | `ACH_CR` | credit | CHK, SAV, MMA | — | |
| ACH debit (e.g. bill pay) | `ACH_DR` | debit | CHK, SAV, MMA | CHK only | NSF if insufficient & no OD |
| Check paid | `CHK_PAID` | debit | CHK | CHK only | NSF if insufficient & no OD |
| Internal transfer | `XFER` | debit+credit pair | CHK, SAV, MMA | CHK only | must have matching counter-entry |
| Fee | `FEE` | debit | all | no (fees don't NSF) | monthly maintenance / NSF fee / OD fee |
| Interest credit | `INT` | credit | SAV, MMA, CD, CHK(if bearing) | — | posted per period at account rate |

Per-transaction properties: `txn_id`, `account_id`, `type`, `amount` (signed by direction), `date`,
`description`, `running_balance` (post-transaction), `counterparty_txn_id` (XFER only), `flags[]`
(`CTR`, `NSF`, `OD`).

## Edge-case flags (consultant-facing; each is a % or toggle in the config)
- `overdraft_allowed_pct` — share of CHK accounts permitted to go negative → produces OD fees.
- `dormant_pct` — share of accounts with no activity > `dormancy_days` → dormancy testing.
- `joint_pct` — share of accounts with ≥2 owners.
- `nsf_events` — inject insufficient-funds attempts → returned item + NSF fee path.
- `large_cash_pct` — share of cash txns ≥ $10,000 → CTR-flagged (BSA/AML testing).
- `structuring_pattern` — optional: clustered just-under-$10k cash deposits → SAR-pattern testing.
- `closed_pct` — share of accounts in `closed`/charged-off status.

## Config instance (what Gemini fills, what Zod validates)
```
{
  institution: { name, type },
  as_of_date,                 // "today" for the dataset
  history_months,             // e.g. 3 → generate ~3 months of transactions
  products_in_scope: [        // only enabled account types
    { type, num_accounts, balance_range:[min,max], interest_rate?, min_balance,
      overdraft_allowed_pct?, term_months? }
  ],
  txn_profile: { avg_txns_per_account_per_month, mix:{ DEP, WDL, ACH_CR, ... } }, // mix sums to 1
  edge_flags: { dormant_pct, joint_pct, nsf_events, large_cash_pct, structuring_pattern, closed_pct },
  size_guard: { max_accounts, max_transactions } // hard caps to keep output bounded
}
```
Zod enforces: enum membership (no invented types), value ranges, `mix` sums to 1.0, caps respected,
CD has `term_months`, overdraft fields only on CHK. Anything missing/contradictory → clarify question,
not a guess.

## Invariants (the test suite — this is the rigor layer)
1. **Reconciliation:** for each account, ordered chronologically, `running_balance` = opening_balance +
   Σ signed amounts; final balance matches.
2. **Legality:** every txn type is legal for its account type (no `CHK_PAID` on a CD, etc.).
3. **Overdraft:** balance goes negative only on CHK accounts with `overdraft_allowed`; elsewhere a debit
   that would overdraw becomes an NSF return + fee, never a negative balance.
4. **CD lock:** no withdrawals/debits on a CD before `maturity_date` (except an explicit
   early-withdrawal-penalty txn, if modeled).
5. **Interest:** `INT` only on interest-bearing accounts; amount ≈ rate × balance × period.
6. **Dates:** every txn `date` is ≥ account `open_date` and ≤ `as_of_date`; ordering is monotonic.
7. **Ownership:** joint accounts have ≥2 `owner_ids`; single have exactly 1.
8. **Fee causality:** every NSF fee follows an NSF event; every OD fee follows an overdraft; monthly
   maintenance fees only where config says so.
9. **Transfer integrity:** every `XFER` debit has exactly one matching `XFER` credit (and vice versa).
10. **CTR flag:** every cash `DEP`/`WDL` ≥ $10,000 carries the `CTR` flag.

## Output
Two flat tables, downloadable as CSV and JSON: `accounts` and `transactions` (joined by `account_id`).
Plus a one-screen "assumptions & summary" the consultant can read before download.

## Deliberate cuts (defensible in the submission)
Loans/credit cards, GL/double-entry accounting, multi-currency, real customer PII, wire transfers,
card/POS networks, and statement-cycle modeling are **out of scope** — v1 targets deposit-account test
data, the most common testing need, with the compliance edges (NSF, OD, CTR) that actually bite.
