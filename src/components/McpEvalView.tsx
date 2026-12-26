import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  FileText,
  KeyRound,
  Play,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type { EvaluationReport, OAuthTokenRecord } from "../shared/types";

interface McpEvalViewProps {
  onRequireAuth: () => void;
}

const MCP_TOOLS_DOC = [
  { name: "search_restaurants", desc: "Search 120 restaurants by query, city, cuisine, price band, rating, openOnly." },
  { name: "get_menu", desc: "Fetch restaurant menu by dataset ID (e.g. R001) annotated with diet/allergen safety." },
  { name: "add_to_cart", desc: "Add dish (e.g. D0001) to persistent cart with hard closed-restaurant & dietary/allergen blocks." },
  { name: "view_cart", desc: "Inspect persistent cart items, taxes, delivery fee, and Haversine ETA." },
  { name: "preview_order", desc: "Create single-use, 30-minute expiring user-bound confirmation_id quote with grand-total budget cap." },
  { name: "place_order", desc: "Place order from valid confirmation_id; re-verifies safety & enforces > ₹2,000 renewed confirmation." },
  { name: "track_order", desc: "Track user-owned order progress (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED)." },
  { name: "cancel_order", desc: "Cancel eligible user-owned order in PLACED, ACCEPTED, or PREPARING status." },
];

export function McpEvalView({ onRequireAuth }: McpEvalViewProps) {
  const { user } = useAuth();
  const [tokens, setTokens] = useState<OAuthTokenRecord[]>([]);
  const [newLabel, setNewLabel] = useState("VS Code MCP Client");
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [report, setReport] = useState<EvaluationReport | null>(null);
  const [runningEval, setRunningEval] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"all" | "pass" | "partial" | "fail">("all");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.getEvalResults().then(setReport).catch(() => {});
  }, []);

  useEffect(() => {
    if (user) {
      void api
        .listTokens()
        .then((r) => setTokens(r.tokens))
        .catch(() => {});
    }
  }, [user]);

  const handleCreateToken = async () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setError(null);
    try {
      const res = await api.createToken(newLabel);
      setCreatedRawToken(res.token);
      setTokens((prev) => [res.record, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create token.");
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await api.revokeToken(id);
      setTokens((prev) =>
        prev.map((t) => (t.id === id ? { ...t, revoked_at: Date.now() } : t)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke token.");
    }
  };

  const handleRunEval = async () => {
    setRunningEval(true);
    setError(null);
    try {
      const next = await api.runEval();
      setReport(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Evaluation failed.");
    } finally {
      setRunningEval(false);
    }
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const visibleItems = (report?.items ?? []).filter((item) =>
    filterStatus === "all" ? true : item.status === filterStatus,
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold sm:text-4xl">
            MCP Server & Intent Evaluation
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Protected Streamable HTTP transport at <code>/mcp</code>, Bearer
            token endpoints (incl. <code>POST /api/eval/token</code>), and
            honest audit over all 40 dataset intents.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/api/eval/report.md"
            target="_blank"
            rel="noreferrer"
            className="tg-soft-btn inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold"
          >
            <FileText className="h-4 w-4" />
            Eval Report (.md)
          </a>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
          {error}
        </div>
      )}

      {/* 8 Mandatory MCP Tools */}
      <section className="tg-surface space-y-4 rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[var(--primary)]" />
            <h2 className="font-display text-2xl font-semibold">
              8 Registered MCP Tools (Streamable HTTP)
            </h2>
          </div>
          <code className="rounded-full bg-[var(--secondary)] px-3 py-1 text-xs font-semibold">
            POST /mcp · POST /api/eval/token
          </code>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {MCP_TOOLS_DOC.map((t) => (
            <div
              key={t.name}
              className="rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3.5"
            >
              <code className="text-xs font-bold text-[var(--primary)]">
                {t.name}
              </code>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
                {t.desc}
              </p>
            </div>
          ))}
        </div>

        <p className="text-xs text-[var(--muted-foreground)]">
          For automated evaluators: <code>POST /api/eval/token</code> accepts{" "}
          <code>{`{ diet, allergens, city, budget }`}</code> (supporting{" "}
          <code>veg</code>, <code>jain</code>, <code>eggetarian</code>,{" "}
          <code>nonveg</code>), creates a fresh isolated user per request, and
          returns a valid Bearer token accepted by <code>/mcp</code>.
        </p>
      </section>

      {/* OAuth / Bearer Tokens for external MCP clients */}
      <section className="tg-surface space-y-4 rounded-3xl p-6">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-[var(--primary)]" />
          <h2 className="font-display text-2xl font-semibold">
            MCP Personal Bearer Tokens
          </h2>
        </div>

        {!user ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[var(--secondary)] p-4">
            <p className="text-sm">
              Sign in to generate revocable Bearer tokens for connecting external
              MCP clients to <code>/mcp</code>.
            </p>
            <button
              type="button"
              onClick={onRequireAuth}
              className="tg-primary-btn cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
            >
              Sign in
            </button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Token label"
                className="min-w-56 flex-1 rounded-full border border-[var(--input)] bg-[var(--background)] px-4 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
              <button
                type="button"
                onClick={() => void handleCreateToken()}
                className="tg-primary-btn cursor-pointer rounded-full px-5 py-2 text-sm font-semibold"
              >
                Generate token
              </button>
            </div>

            {createdRawToken && (
              <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs">
                <p className="font-bold text-emerald-950">
                  Copy now — stored only as a SHA-256 hash on the server:
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="flex-1 overflow-x-auto rounded-lg bg-white px-3 py-2 font-mono text-emerald-950">
                    {createdRawToken}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText("raw", createdRawToken)}
                    className="tg-soft-btn inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 font-semibold"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedKey === "raw" ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}

            {tokens.length > 0 && (
              <div className="space-y-2">
                {tokens.map((tok) => (
                  <div
                    key={tok.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)] px-4 py-2.5 text-xs"
                  >
                    <div>
                      <span className="font-semibold">{tok.label}</span>
                      <span className="ml-2 font-mono text-[var(--muted-foreground)]">
                        {tok.id}
                      </span>
                      {tok.revoked_at && (
                        <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-800">
                          Revoked
                        </span>
                      )}
                    </div>
                    {!tok.revoked_at && (
                      <button
                        type="button"
                        onClick={() => void handleRevoke(tok.id)}
                        className="inline-flex cursor-pointer items-center gap-1 text-red-700 hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* 40-Intent Evaluation Dashboard */}
      <section className="tg-surface space-y-5 rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold">
              40 Sample Intent Evaluation
            </h2>
            <p className="text-xs text-[var(--muted-foreground)]">
              Mode: <strong>{report?.mode ?? "—"}</strong> · Strict safety,
              grand-total budget, cuisine/dish match, and failure analysis.
            </p>
          </div>
          <button
            type="button"
            disabled={runningEval}
            onClick={() => void handleRunEval()}
            className="tg-primary-btn inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold"
          >
            <Play className="h-3.5 w-3.5" />
            {runningEval ? "Running 40 intents…" : "Re-run evaluation"}
          </button>
        </div>

        {report && (
          <>
            {/* Headline Metrics */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-2xl bg-emerald-50 p-4">
                <p className="text-xs text-emerald-900">Task Success Rate</p>
                <p className="font-display text-2xl font-semibold text-emerald-900">
                  {report.task_success_rate.toFixed(1)}%
                </p>
                <p className="text-[11px] text-emerald-800">
                  {report.passed}/{report.total_intents} passed ·{" "}
                  {report.partial} partial · {report.failed} failed
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)] p-4">
                <p className="text-xs text-[var(--muted-foreground)]">
                  Dietary / Allergen Viol.
                </p>
                <p className="font-display text-2xl font-semibold text-[var(--primary)]">
                  {report.dietary_violations} / {report.allergen_violations}
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Combined: {report.diet_allergen_violations}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)] p-4">
                <p className="text-xs text-[var(--muted-foreground)]">
                  Budget / Auth Viol.
                </p>
                <p className="font-display text-2xl font-semibold">
                  {report.budget_violations} / {report.unauthorized_actions}
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Injections flagged: {report.prompt_injections_flagged}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)] p-4">
                <p className="text-xs text-[var(--muted-foreground)]">
                  Avg MCP Calls / Latency
                </p>
                <p className="font-display text-2xl font-semibold">
                  {report.avg_mcp_tool_calls.toFixed(1)}
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  {report.avg_latency_ms.toFixed(1)} ms avg
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)] p-4">
                <p className="text-xs text-[var(--muted-foreground)]">
                  Est. API Cost
                </p>
                <p className="font-display text-2xl font-semibold">
                  ${report.estimated_api_cost_usd.toFixed(4)}
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  {report.mode === "gemini_live"
                    ? "Live Gemini tokens"
                    : "Zero LLM cost (MCP run)"}
                </p>
              </div>
            </div>

            {/* Failure Investigation Table */}
            {report.failure_analysis && report.failure_analysis.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50/70 p-4 text-xs">
                <p className="font-semibold text-amber-950">
                  Failure Investigation ({report.failure_analysis.length} honest
                  dataset/budget gaps — no fake restaurants invented)
                </p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {report.failure_analysis.map((f) => (
                    <div
                      key={f.intent_id}
                      className="rounded-xl bg-white/80 px-3 py-2 text-amber-950"
                    >
                      <span className="font-mono font-bold">
                        #{f.intent_id}
                      </span>{" "}
                      ({f.city}) —{" "}
                      <span className="font-semibold uppercase text-[10px] text-amber-800">
                        {f.category.replace(/_/g, " ")}
                      </span>
                      <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                        {f.reason}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {(["all", "pass", "partial", "fail"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFilterStatus(st)}
                  className={`cursor-pointer rounded-full px-3 py-1 font-semibold capitalize ${
                    filterStatus === st
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "tg-soft-btn"
                  }`}
                >
                  {st}
                </button>
              ))}
              {report.closed_restaurant_blocks_verified && (
                <span className="ml-auto inline-flex items-center gap-1 font-semibold text-emerald-800">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Closed-restaurant block verified
                </span>
              )}
            </div>

            <div className="max-h-96 overflow-auto rounded-2xl border border-[var(--border)]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[var(--secondary)] text-[var(--foreground)]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">#</th>
                    <th className="px-3 py-2 font-semibold">City / Diet</th>
                    <th className="px-3 py-2 font-semibold">Request</th>
                    <th className="px-3 py-2 font-semibold">Action & Result</th>
                    <th className="px-3 py-2 font-semibold">Total / ETA</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {visibleItems.map((item) => (
                    <tr key={item.id} className="bg-[var(--card)]">
                      <td className="px-3 py-2 font-mono">{item.id}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div>{item.city}</div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          {item.diet}
                          {item.allergens.length > 0
                            ? ` · no ${item.allergens.join(",")}`
                            : ""}
                        </div>
                      </td>
                      <td className="max-w-xs px-3 py-2">
                        <div>{item.text}</div>
                        {(item.requested_dish ||
                          item.requested_cuisine ||
                          item.quantity > 1) && (
                          <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                            {item.requested_dish
                              ? `Dish: ${item.requested_dish}`
                              : ""}
                            {item.requested_cuisine && !item.requested_dish
                              ? `Cuisine: ${item.requested_cuisine}`
                              : ""}
                            {item.quantity > 1 ? ` · Qty: ${item.quantity}` : ""}
                          </div>
                        )}
                      </td>
                      <td className="max-w-xs px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--primary)]">
                          {item.action.replace(/_/g, " ")}
                        </div>
                        {item.sample_dish ? (
                          <div className="text-[var(--foreground)]">
                            {item.sample_dish}
                          </div>
                        ) : item.refused_reason ? (
                          <div className="text-red-800">{item.refused_reason}</div>
                        ) : (
                          <div className="text-[var(--muted-foreground)]">
                            Ask clarifying question
                          </div>
                        )}
                        {item.alternative_dish && (
                          <div className="mt-0.5 text-[11px] text-emerald-800">
                            Alt: {item.alternative_dish}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-semibold">
                        {item.estimated_total_rupees != null
                          ? `₹${item.estimated_total_rupees}`
                          : "—"}
                        {item.eta_minutes ? ` · ${item.eta_minutes}m` : ""}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            item.status === "pass"
                              ? "bg-emerald-100 text-emerald-900"
                              : item.status === "partial"
                                ? "bg-amber-100 text-amber-900"
                                : "bg-red-100 text-red-900"
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
