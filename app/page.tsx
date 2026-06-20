"use client";

import { useState, useCallback, useMemo } from "react";
import type { Config, Account, Transaction } from "@/lib/schema";
import { generate } from "@/lib/generator";
import {
  minimalConfig,
  maxedEdgeConfig,
  cdHeavyConfig,
} from "@/lib/sample-configs";

// ── Types ────────────────────────────────────────────────────────────────────

interface ApiResponse {
  status: "ready" | "needs_clarification" | "error" | "rate_limited";
  config: Config | null;
  assumptions: string[];
  clarifications: string[];
  warnings: string[];
  error?: string;
  retry_after?: number | null;
}

interface DatasetResult {
  config: Config;
  accounts: Account[];
  transactions: Transaction[];
  seed: number;
  assumptions: string[];
  warnings: string[];
  fromExample: boolean;
}

// ── Example presets ──────────────────────────────────────────────────────────

const EXAMPLES = [
  {
    label: "Small community bank — checking only",
    description:
      "A small community bank called First Community Bank with 5 checking accounts, some with overdraft, a few dormant and joint accounts, 3 months of history",
    config: minimalConfig,
  },
  {
    label: "Credit union — full product mix + edge cases",
    description:
      "Valley Credit Union with share drafts, share savings, and money markets. Heavy overdraft, lots of joint accounts, some large cash and dormant accounts, 6 months of activity",
    config: maxedEdgeConfig,
  },
  {
    label: "Heritage bank — CD-heavy portfolio",
    description:
      "Heritage Savings Bank focused on CDs (12-month and 24-month terms) plus savings and a few checking accounts. 12 months of history, some joint accounts",
    config: cdHeavyConfig,
  },
];

// ── CSV helpers ──────────────────────────────────────────────────────────────

function accountsToCsv(accounts: Account[]): string {
  const headers = [
    "account_id", "type", "owner_ids", "open_date", "status",
    "interest_rate", "min_balance", "overdraft_allowed",
    "term_months", "maturity_date", "opening_balance",
  ];
  const rows = accounts.map((a) =>
    [
      a.account_id, a.type, a.owner_ids.join(";"), a.open_date, a.status,
      a.interest_rate ?? "", a.min_balance, a.overdraft_allowed,
      a.term_months ?? "", a.maturity_date ?? "", a.opening_balance,
    ].join(",")
  );
  return [headers.join(","), ...rows].join("\n");
}

function transactionsToCsv(txns: Transaction[]): string {
  const headers = [
    "txn_id", "account_id", "type", "amount", "date",
    "description", "running_balance", "counterparty_txn_id", "flags",
  ];
  const rows = txns.map((t) =>
    [
      t.txn_id, t.account_id, t.type, t.amount, t.date,
      `"${t.description}"`, t.running_balance,
      t.counterparty_txn_id ?? "", t.flags.join(";"),
    ].join(",")
  );
  return [headers.join(","), ...rows].join("\n");
}

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Reconciliation check ─────────────────────────────────────────────────────

function checkReconciliation(
  accounts: Account[],
  transactions: Transaction[]
): boolean {
  for (const acct of accounts) {
    const txns = transactions
      .filter((t) => t.account_id === acct.account_id)
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.txn_id.localeCompare(b.txn_id)
      );
    let bal = acct.opening_balance;
    for (const t of txns) {
      bal = Math.round((bal + t.amount) * 100) / 100;
      if (Math.abs(t.running_balance - bal) > 0.01) return false;
    }
  }
  return true;
}

// ── Config summary ───────────────────────────────────────────────────────────

function ConfigSummary({ config }: { config: Config }) {
  const typeLabels: Record<string, string> = {
    CHK: "Checking", SAV: "Savings", MMA: "Money Market", CD: "Certificate of Deposit",
  };
  const totalAccounts = config.products_in_scope.reduce((s, p) => s + p.num_accounts, 0);

  return (
    <div className="space-y-2.5 text-sm text-slate-600">
      <p>
        <span className="font-semibold text-slate-900">{config.institution.name}</span>
        {" "}({config.institution.type === "credit_union" ? "Credit Union" : "Bank"})
        {" "}&middot; {config.history_months} months of history through {config.as_of_date}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {config.products_in_scope.map((p, i) => (
          <span
            key={i}
            className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-150"
          >
            {typeLabels[p.type] ?? p.type}
            <span className="text-slate-400">&times;{p.num_accounts}</span>
            {p.interest_rate ? (
              <span className="text-slate-400">
                @{(p.interest_rate * 100).toFixed(1)}%
              </span>
            ) : null}
          </span>
        ))}
      </div>
      <p className="text-xs text-slate-500 leading-relaxed">
        ~{totalAccounts} accounts &middot; ~{config.txn_profile.avg_txns_per_account_per_month} txns/acct/mo
        {config.edge_flags.dormant_pct > 0 && ` · ${(config.edge_flags.dormant_pct * 100).toFixed(0)}% dormant`}
        {config.edge_flags.joint_pct > 0 && ` · ${(config.edge_flags.joint_pct * 100).toFixed(0)}% joint`}
        {config.edge_flags.nsf_events > 0 && ` · ${config.edge_flags.nsf_events} NSF events`}
        {config.edge_flags.large_cash_pct > 0 && ` · ${(config.edge_flags.large_cash_pct * 100).toFixed(0)}% large cash`}
        {config.edge_flags.closed_pct > 0 && ` · ${(config.edge_flags.closed_pct * 100).toFixed(0)}% closed`}
      </p>
    </div>
  );
}

// ── Inline SVG icons (no deps) ───────────────────────────────────────────────

function IconDescribe() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <polyline points="10 9 9 9 8 9" />
    </svg>
  );
}

function IconValidate() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <polyline points="9 12 11 14 15 10" />
    </svg>
  );
}

function IconDownload() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function IconDownloadSmall() {
  return (
    <svg className="h-4 w-4 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
    </svg>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────

export default function Home() {
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DatasetResult | null>(null);
  const [clarifications, setClarifications] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"accounts" | "transactions">("accounts");
  const [priorConfig, setPriorConfig] = useState<Config | null>(null);
  const [refineInput, setRefineInput] = useState("");
  const [refineLoading, setRefineLoading] = useState(false);

  const reconciles = useMemo(
    () => (result ? checkReconciliation(result.accounts, result.transactions) : false),
    [result]
  );

  const clearState = useCallback(() => {
    setResult(null);
    setClarifications([]);
    setErrorMsg(null);
    setPriorConfig(null);
    setRefineInput("");
  }, []);

  const generateFromConfig = useCallback(
    (config: Config, assumptions: string[], fromExample: boolean) => {
      const seed = Math.floor(Math.random() * 100000);
      const { accounts, transactions } = generate(config, seed);
      setResult({
        config,
        accounts,
        transactions,
        seed,
        assumptions,
        warnings: [],
        fromExample,
      });
      setClarifications([]);
      setErrorMsg(null);
      setPriorConfig(config);
      setActiveTab("accounts");
    },
    []
  );

  const submitDescription = useCallback(
    async (desc: string, prior?: Config) => {
      setLoading(true);
      setClarifications([]);
      setErrorMsg(null);

      try {
        const res = await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            description: desc,
            prior_config: prior ?? undefined,
          }),
        });

        const data: ApiResponse = await res.json();

        if (data.status === "rate_limited") {
          setErrorMsg(
            data.error ??
              "The AI is briefly at its free-tier limit. Try one of the example presets below, or retry in a moment."
          );
          return;
        }

        if (data.status === "error") {
          setErrorMsg(data.error ?? "Something went wrong. Please try again.");
          return;
        }

        if (data.status === "needs_clarification") {
          setClarifications(data.clarifications);
          return;
        }

        if (data.status === "ready" && data.config) {
          generateFromConfig(data.config, data.assumptions, false);
        }
      } catch {
        setErrorMsg(
          "Could not reach the server. Try one of the example presets below — they work offline."
        );
      } finally {
        setLoading(false);
      }
    },
    [generateFromConfig]
  );

  const handleSubmit = useCallback(() => {
    if (!description.trim()) return;
    submitDescription(description.trim());
  }, [description, submitDescription]);

  const handleRefine = useCallback(() => {
    if (!refineInput.trim() || !priorConfig) return;
    setRefineLoading(true);
    submitDescription(refineInput.trim(), priorConfig).finally(() =>
      setRefineLoading(false)
    );
  }, [refineInput, priorConfig, submitDescription]);

  const handleReshuffle = useCallback(() => {
    if (!result) return;
    const newSeed = Math.floor(Math.random() * 100000);
    const data = generate(result.config, newSeed);
    setResult({ ...result, ...data, seed: newSeed });
  }, [result]);

  const handleExampleClick = useCallback(
    (example: (typeof EXAMPLES)[number]) => {
      setDescription(example.description);
      generateFromConfig(example.config, ["Using prebuilt example configuration — no AI call needed"], true);
    },
    [generateFromConfig]
  );

  return (
    <div className="flex min-h-screen flex-col">
      <div className="mx-auto w-full max-w-[52rem] flex-1 px-5 sm:px-8">

        {/* ── Header ──────────────────────────────────────────────── */}
        <header className="pb-8 pt-10 sm:pt-14">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white text-sm font-bold shadow-sm">
              N
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
                Nymbus TestGen
              </h1>
            </div>
          </div>
          <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-slate-500">
            Describe a client bank&apos;s configuration in plain English and get a
            realistic, schema-valid synthetic test dataset — no engineering help needed.
          </p>
        </header>

        {/* ── How it works strip (empty state context) ────────────── */}
        {!result && (
          <section className="mb-8 rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="How it works">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {[
                { icon: <IconDescribe />, step: "1", title: "Describe the bank", body: "Plain English — products, volumes, edge cases." },
                { icon: <IconValidate />, step: "2", title: "AI infers a config", body: "Validated against a fixed schema. Assumptions visible." },
                { icon: <IconDownload />, step: "3", title: "Get your dataset", body: "Reconciling accounts + transactions. CSV or JSON." },
              ].map((s) => (
                <div key={s.step} className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                    {s.icon}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-800">{s.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{s.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ── Example chips ───────────────────────────────────────── */}
        <section className="mb-6">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Quick start — works offline, no AI needed
          </p>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((ex, i) => (
              <button
                key={i}
                onClick={() => handleExampleClick(ex)}
                className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm text-slate-600 shadow-sm hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 active:scale-[0.98]"
              >
                {ex.label}
              </button>
            ))}
          </div>
        </section>

        {/* ── Main input ──────────────────────────────────────────── */}
        <section className="mb-8">
          <label
            htmlFor="description"
            className="mb-1.5 block text-sm font-semibold text-slate-700"
          >
            Or describe the bank using AI
          </label>
          <textarea
            id="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder='e.g. "A small credit union with mostly share drafts and a few 12-month CDs, some overdraft accounts, about 3 months of activity…"'
            rows={3}
            className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-800 shadow-sm placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none resize-none"
          />
          <div className="mt-3 flex items-center gap-3">
            <button
              onClick={handleSubmit}
              disabled={loading || !description.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {loading ? (
                <>
                  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                    <path d="M4 12a8 8 0 018-8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className="opacity-75" />
                  </svg>
                  Analyzing&hellip;
                </>
              ) : (
                "Generate dataset"
              )}
            </button>
            {result && (
              <button
                onClick={() => { clearState(); setDescription(""); }}
                className="text-sm text-slate-400 hover:text-slate-600"
              >
                Start over
              </button>
            )}
          </div>
        </section>

        {/* ── Error message ───────────────────────────────────────── */}
        {errorMsg && (
          <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4">
            <p className="text-sm font-medium text-amber-800">{errorMsg}</p>
          </div>
        )}

        {/* ── Clarifications ──────────────────────────────────────── */}
        {clarifications.length > 0 && (
          <div className="mb-6 rounded-xl border border-blue-200 bg-blue-50 px-5 py-4">
            <p className="mb-2 text-sm font-semibold text-blue-800">
              A few things to clarify before generating:
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {clarifications.map((c, i) => (
                <li key={i} className="text-sm text-blue-700">{c}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-blue-500">
              Add more detail to your description above and resubmit.
            </p>
          </div>
        )}

        {/* ── Results ─────────────────────────────────────────────── */}
        {result && (
          <div className="space-y-5 pb-4">

            {/* Assumptions */}
            {result.assumptions.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                <h2 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                  Assumptions &amp; AI-inferred settings
                </h2>
                <ul className="space-y-1.5">
                  {result.assumptions.map((a, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm leading-snug text-slate-600">
                      <span className="mt-[3px] h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
                      {a}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Warnings */}
            {result.warnings.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-3">
                {result.warnings.map((w, i) => (
                  <p key={i} className="text-sm text-amber-700">{w}</p>
                ))}
              </div>
            )}

            {/* Config summary */}
            <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
              <h2 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                Configuration summary
              </h2>
              <ConfigSummary config={result.config} />
            </div>

            {/* Trust badge + stats + reshuffle */}
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  reconciles
                    ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border border-red-200 bg-red-50 text-red-700"
                }`}
              >
                {reconciles ? "\u2713" : "\u2717"}{" "}
                {reconciles ? "All balances reconcile" : "Reconciliation mismatch"}
              </span>
              <span className="text-xs text-slate-400">
                {result.accounts.length} accounts &middot;{" "}
                {result.transactions.length} transactions &middot; seed {result.seed}
              </span>
              <button
                onClick={handleReshuffle}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-sm hover:bg-slate-50"
                title="Generate with a new random seed"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0118.8-4.3M22 12.5a10 10 0 01-18.8 4.3" />
                </svg>
                Reshuffle
              </button>
            </div>

            {/* Data preview tabs */}
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <div className="flex border-b border-slate-100">
                {(["accounts", "transactions"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`px-5 py-3 text-sm font-medium ${
                      activeTab === tab
                        ? "border-b-2 border-indigo-600 text-indigo-700"
                        : "text-slate-400 hover:text-slate-600"
                    }`}
                  >
                    {tab === "accounts" ? "Accounts" : "Transactions"}
                    <span className="ml-1.5 text-xs text-slate-400">
                      ({tab === "accounts" ? result.accounts.length : result.transactions.length})
                    </span>
                  </button>
                ))}
              </div>

              {/* Tables — intentionally "boring", highly legible */}
              <div className="overflow-x-auto">
                {activeTab === "accounts" ? (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">ID</th>
                        <th className="px-4 py-2.5 font-medium">Type</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 font-medium">Owners</th>
                        <th className="px-4 py-2.5 font-medium text-right">Opening $</th>
                        <th className="px-4 py-2.5 font-medium">OD</th>
                        <th className="px-4 py-2.5 font-medium">Opened</th>
                        <th className="px-4 py-2.5 font-medium text-right">Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {result.accounts.slice(0, 50).map((a) => (
                        <tr key={a.account_id} className="hover:bg-slate-50/50">
                          <td className="px-4 py-2 font-mono text-slate-500">{a.account_id}</td>
                          <td className="px-4 py-2">
                            <span className="inline-flex rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-600">
                              {a.type}
                            </span>
                          </td>
                          <td className="px-4 py-2">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              a.status === "active" ? "bg-emerald-50 text-emerald-600" :
                              a.status === "dormant" ? "bg-amber-50 text-amber-600" :
                              "bg-slate-100 text-slate-500"
                            }`}>
                              {a.status}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-slate-600">{a.owner_ids.length}</td>
                          <td className="px-4 py-2 text-right font-mono text-slate-700">
                            ${a.opening_balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-4 py-2">
                            {a.overdraft_allowed ? (
                              <span className="text-emerald-500 font-medium">Y</span>
                            ) : (
                              <span className="text-slate-300">&mdash;</span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-slate-500">{a.open_date}</td>
                          <td className="px-4 py-2 text-right font-mono text-slate-500">
                            {a.interest_rate ? `${(a.interest_rate * 100).toFixed(2)}%` : "\u2014"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">ID</th>
                        <th className="px-4 py-2.5 font-medium">Account</th>
                        <th className="px-4 py-2.5 font-medium">Type</th>
                        <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                        <th className="px-4 py-2.5 font-medium">Date</th>
                        <th className="px-4 py-2.5 font-medium text-right">Balance</th>
                        <th className="px-4 py-2.5 font-medium">Flags</th>
                        <th className="px-4 py-2.5 font-medium">Description</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {result.transactions.slice(0, 50).map((t) => (
                        <tr key={t.txn_id} className="hover:bg-slate-50/50">
                          <td className="px-4 py-2 font-mono text-slate-500">{t.txn_id}</td>
                          <td className="px-4 py-2 font-mono text-slate-500">{t.account_id}</td>
                          <td className="px-4 py-2">
                            <span className="inline-flex rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-600">
                              {t.type}
                            </span>
                          </td>
                          <td className={`px-4 py-2 text-right font-mono ${
                            t.amount < 0 ? "text-red-600" : t.amount > 0 ? "text-emerald-600" : "text-slate-400"
                          }`}>
                            {t.amount < 0 ? "\u2212" : "+"}${Math.abs(t.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-4 py-2 text-slate-500">{t.date}</td>
                          <td className="px-4 py-2 text-right font-mono text-slate-700">
                            ${t.running_balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-4 py-2">
                            {t.flags.length > 0 ? (
                              <span className="inline-flex gap-1">
                                {t.flags.map((f) => (
                                  <span
                                    key={f}
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                      f === "CTR" ? "bg-purple-100 text-purple-700" :
                                      f === "NSF" ? "bg-red-100 text-red-700" :
                                      "bg-amber-100 text-amber-700"
                                    }`}
                                  >
                                    {f}
                                  </span>
                                ))}
                              </span>
                            ) : (
                              <span className="text-slate-300">&mdash;</span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-slate-500 max-w-[200px] truncate">
                            {t.description}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-400">
                Showing first {Math.min(50, activeTab === "accounts" ? result.accounts.length : result.transactions.length)} of{" "}
                {activeTab === "accounts" ? result.accounts.length : result.transactions.length} rows
              </div>
            </div>

            {/* Download buttons */}
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() =>
                  downloadBlob(
                    accountsToCsv(result.accounts),
                    `accounts_${result.config.institution.name.replace(/\s+/g, "_")}.csv`,
                    "text/csv"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <IconDownloadSmall />
                accounts.csv
              </button>
              <button
                onClick={() =>
                  downloadBlob(
                    transactionsToCsv(result.transactions),
                    `transactions_${result.config.institution.name.replace(/\s+/g, "_")}.csv`,
                    "text/csv"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <IconDownloadSmall />
                transactions.csv
              </button>
              <button
                onClick={() =>
                  downloadBlob(
                    JSON.stringify(
                      { config: result.config, accounts: result.accounts, transactions: result.transactions },
                      null,
                      2
                    ),
                    `testdata_${result.config.institution.name.replace(/\s+/g, "_")}.json`,
                    "application/json"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <IconDownloadSmall />
                combined.json
              </button>
            </div>

            {/* Refine input */}
            <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Refine with AI &mdash; adjust the configuration
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={refineInput}
                  onChange={(e) => setRefineInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !refineLoading) handleRefine();
                  }}
                  placeholder='e.g. "Add more dormant accounts, fewer CDs, bump history to 6 months"'
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
                <button
                  onClick={handleRefine}
                  disabled={refineLoading || !refineInput.trim()}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {refineLoading ? "Refining\u2026" : "Refine"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Footer ────────────────────────────────────────────────── */}
      <footer className="mt-auto border-t border-slate-150 bg-white">
        <div className="mx-auto flex max-w-[52rem] flex-col items-center gap-2 px-5 py-6 sm:flex-row sm:justify-between sm:py-5">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <div className="flex h-5 w-5 items-center justify-center rounded bg-indigo-600 text-[9px] font-bold text-white">N</div>
            <span>Nymbus TestGen</span>
          </div>
          <p className="text-center text-[11px] leading-relaxed text-slate-400 sm:text-right">
            AI interprets your description &middot; Deterministic code generates the rows &middot; All balances reconcile by construction
          </p>
        </div>
      </footer>
    </div>
  );
}
