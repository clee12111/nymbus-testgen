# Nymbus TestGen

Synthetic test-data generator for community banks and credit unions. A non-technical implementation consultant describes a client bank's configuration in plain English and gets a realistic, schema-valid test dataset (deposit accounts + transactions) — no engineering help needed.

## Quick start (local)

```bash
npm install
cp .env.example .env.local        # then paste your Gemini API key
npm run dev                        # → http://localhost:3000
```

**No API key?** The 3 example presets work entirely offline — click one to generate, preview, and download a dataset with zero API calls.

## Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `GEMINI_API_KEY` | For AI mode | — | Google Gemini API key ([get one free](https://aistudio.google.com/apikey)) |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Gemini model name (auto-falls back on quota hit) |

## Architecture

The core bet: **the LLM writes the spec, deterministic code writes the rows.**

1. The consultant describes the bank in plain English.
2. A server-side Gemini call maps that description into a **config object constrained to a fixed Zod
   schema** (`lib/schema.ts`) — products, account types, transaction mix, edge-case flags. The model
   fills the config; it never emits data rows and cannot invent fields or enum values.
3. Zod validates the config. Vague or contradictory input returns clarifying questions instead of a
   guess, and the AI's inferred settings (rates, balances, mix, edge levels) are surfaced as visible
   assumptions.
4. A seeded, deterministic generator (`lib/generator.ts`) turns the validated config into accounts +
   transactions, enforcing 10 banking invariants **by construction**: balances reconcile, only legal
   transaction/account-type pairs, overdraft only where allowed, CDs locked until maturity, fee
   causality (NSF/OD), matched transfer pairs, CTR flags on cash >= $10k.
5. The consultant previews, refines in natural language, and downloads CSV/JSON.

Because the generator is pure, the example presets run entirely client-side with no API call — the
tool still works when the LLM is rate-limited. Correctness is proven by a 64+ test suite, not hoped
for in a prompt.

## Simplifications & scope (deliberate, for a short build)

- Transaction amounts follow a lognormal shape (realistic distribution) but are not fitted to a real
  institution's data.
- Interest is monthly simple interest, not daily accrual.
- Reg D monthly withdrawal caps are not modeled (the limit was suspended in 2020); SAV/MMA withdrawal
  counts are unconstrained.
- Contradiction detection is best-effort (model-driven plus light config checks), not a full rule
  engine.
- Out of scope by design: loans, credit cards, GL/double-entry, wires, multi-currency, real PII,
  statement cycles. v1 targets deposit-account test data — the most common pre-go-live need.

## Deploy to Vercel

1. Push this repo to GitHub.
2. Go to [vercel.com/new](https://vercel.com/new) and import the repo.
3. In **Environment Variables**, add:
   - `GEMINI_API_KEY` = your key
   - `GEMINI_MODEL` = `gemini-2.5-flash` (or leave blank for default)
4. Click **Deploy**. Done — no custom server config needed.

## Scripts

| Command | What it does |
|---------|-------------|
| `npm run dev` | Start dev server |
| `npm run build` | Production build |
| `npm test` | Run Vitest (64+ tests — invariants + extract + generator) |
| `npm run demo` | CLI demo of the generator |
