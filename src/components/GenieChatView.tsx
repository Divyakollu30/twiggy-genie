import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  MessageSquarePlus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Volume2,
  Wrench,
  X,
} from "lucide-react";
import { api, streamChatSse, type AiProviderStatus } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import {
  VoiceControls,
  VoiceListeningBar,
  VoicePermissionPanel,
  isTtsSupported,
  speakText,
  stopSpeaking,
  useVoiceSession,
  type VoiceLang,
} from "./VoiceControls";
import type { OrderChatNotification } from "../App";
import type {
  ConversationMessage,
  ConversationSummary,
  OrderPreview,
  OrderRecord,
  ToolCallTrace,
} from "../shared/types";

interface GenieChatViewProps {
  initialPrompt?: string | null;
  onConsumePrompt?: () => void;
  onRequireAuth: () => void;
  onOrderPlaced?: () => void;
  orderNotifications?: OrderChatNotification[];
  onDismissNotifications?: () => void;
}

const STARTER_PROMPTS = [
  "Find an open vegetarian restaurant in Bengaluru with spicy dishes under ₹350 and no peanuts.",
  "Order my usual.",
  "Mujhe 300 rupees ke andar veg food suggest karo.",
  "Do paneer biryani add karo aur order preview dikhao.",
  "मुझे तीखा वेज खाना ₹350 के अंदर बताओ।",
  "Remember that I prefer mild spice and less oil.",
];

interface LiveToolCard {
  id: string;
  name: string;
  status: "running" | "ok" | "error";
  transport?: "mcp_streamable_http" | "backend_service";
  summary?: string;
  durationMs?: number;
}

function formatProviderSubtitle(status: AiProviderStatus | null): string {
  if (!status) return "Built-in ordering engine (no API key) + ";
  if (!status.available || !status.active_provider) {
    return "Selected model provider unavailable (set AI_PROVIDER=local for built-in mode) · ";
  }
  if (status.active_provider === "local") {
    return "Built-in rule-based engine (no API key) + ";
  }
  if (status.active_provider === "ollama") {
    return `Live SSE via Ollama (${status.active_model ?? "local"}) + `;
  }
  if (status.active_provider === "openai_compatible") {
    return `Live SSE via Self-hosted (${status.active_model ?? "local"}) + `;
  }
  return `Live SSE via Gemini (${status.active_model ?? "opt-in"}) + `;
}

export function GenieChatView({
  initialPrompt,
  onConsumePrompt,
  onRequireAuth,
  onOrderPlaced,
  orderNotifications = [],
  onDismissNotifications,
}: GenieChatViewProps) {
  const { user, refreshCart } = useAuth();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [thinkingStatus, setThinkingStatus] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [liveTools, setLiveTools] = useState<LiveToolCard[]>([]);
  const [streamingPreview, setStreamingPreview] = useState<OrderPreview | null>(
    null,
  );
  const [streamingOrder, setStreamingOrder] = useState<OrderRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<AiProviderStatus | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("en-IN");
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [renewedConfirmMap, setRenewedConfirmMap] = useState<
    Record<string, boolean>
  >({});

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const userStoppedRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);

  const voiceSession = useVoiceSession({
    voiceLang,
    currentInput: input,
    onInputChange: setInput,
    onNotice: setVoiceError,
  });

  const refreshAiStatus = async () => {
    try {
      const next = await api.aiStatus();
      setAiStatus(next);
    } catch {
      // Keep UI responsive if status endpoint is temporarily unreachable
    }
  };

  const resetStreamDraft = () => {
    setThinkingStatus(null);
    setStreamingText("");
    setLiveTools([]);
    setStreamingPreview(null);
    setStreamingOrder(null);
  };

  const loadConversations = async (preferredId?: string | null) => {
    if (!user) return;
    try {
      const res = await api.listConversations();
      setConversations(res.conversations);
      const hashId = window.location.hash.match(/chat=([a-zA-Z0-9_]+)/)?.[1];
      const target =
        preferredId ||
        (hashId && res.conversations.some((c) => c.id === hashId)
          ? hashId
          : null) ||
        res.conversations[0]?.id ||
        null;
      if (target) {
        await selectConversation(target);
      } else {
        activeIdRef.current = null;
        setActiveId(null);
        setMessages([]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load conversations.",
      );
    }
  };

  const selectConversation = async (id: string, opts?: { preserveError?: boolean }) => {
    if (activeIdRef.current && activeIdRef.current !== id) {
      voiceSession.stopIfActive();
    }
    if (activeIdRef.current && activeIdRef.current !== id && abortRef.current) {
      userStoppedRef.current = true;
      abortRef.current.abort();
      abortRef.current = null;
      sendingRef.current = false;
      setSending(false);
      resetStreamDraft();
    }
    activeIdRef.current = id;
    setActiveId(id);
    window.history.replaceState(null, "", `#chat=${id}`);
    if (!opts?.preserveError) {
      setError(null);
      setLastFailedPrompt(null);
    }
    try {
      const res = await api.getConversation(id);
      if (activeIdRef.current === id) {
        setMessages(res.messages);
      }
    } catch (err) {
      if (activeIdRef.current === id) {
        setError(err instanceof Error ? err.message : "Could not open chat.");
      }
    }
  };

  useEffect(() => {
    void refreshAiStatus();
    if (user) {
      void loadConversations();
    }
    return () => {
      userStoppedRef.current = true;
      abortRef.current?.abort();
      abortRef.current = null;
      sendingRef.current = false;
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (initialPrompt && user) {
      setInput(initialPrompt);
      onConsumePrompt?.();
    }
  }, [initialPrompt, user, onConsumePrompt]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending, streamingText, liveTools]);

  if (!user) {
    return (
      <section className="tg-surface mx-auto max-w-lg rounded-3xl p-8 text-center">
        <MessageSquarePlus className="mx-auto h-10 w-10 text-[var(--primary)]" />
        <h1 className="mt-4 font-display text-3xl font-semibold">
          Sign in to chat with Twiggy Genie
        </h1>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">
          Each user gets separate saved conversations synced to the database,
          streaming responses with no external API key required, voice & Hinglish
          ordering, and authenticated access to all 8 MCP tools.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="tg-primary-btn mt-6 cursor-pointer rounded-full px-6 py-2.5 text-sm font-semibold"
        >
          Sign in / Create account
        </button>
      </section>
    );
  }

  const handleNewChat = async () => {
    if (abortRef.current) {
      userStoppedRef.current = true;
      abortRef.current.abort();
      abortRef.current = null;
      sendingRef.current = false;
      setSending(false);
      resetStreamDraft();
    }
    setError(null);
    setLastFailedPrompt(null);
    try {
      const created = await api.createConversation("New food order chat");
      setConversations((prev) => [created, ...prev]);
      activeIdRef.current = created.id;
      setActiveId(created.id);
      setMessages([]);
      window.history.replaceState(null, "", `#chat=${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create chat.");
    }
  };

  const handleDeleteChat = async (id: string) => {
    try {
      await api.deleteConversation(id);
      const nextList = conversations.filter((c) => c.id !== id);
      setConversations(nextList);
      if (activeId === id) {
        if (nextList[0]) {
          await selectConversation(nextList[0].id);
        } else {
          activeIdRef.current = null;
          setActiveId(null);
          setMessages([]);
          window.history.replaceState(null, "", "#chat");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete chat.");
    }
  };

  const handleStopStream = () => {
    userStoppedRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    sendingRef.current = false;
    setSending(false);
    setThinkingStatus(null);
  };

  const handleSend = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || sending || sendingRef.current) return;
    sendingRef.current = true;
    userStoppedRef.current = false;
    setError(null);
    setLastFailedPrompt(null);
    setVoiceError(null);
    voiceSession.stopIfActive();
    stopSpeaking();
    resetStreamDraft();
    setSending(true);

    let targetId = activeIdRef.current ?? activeId;
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (!targetId) {
        const created = await api.createConversation(content.slice(0, 50));
        setConversations((prev) => [created, ...prev]);
        targetId = created.id;
        activeIdRef.current = targetId;
        setActiveId(targetId);
        window.history.replaceState(null, "", `#chat=${targetId}`);
      }
      if (!textOverride) setInput("");

      let streamHadError = false;
      let receivedDone = false;

      await streamChatSse(targetId, content, {
        signal: controller.signal,
        onUserMessage: (userMsg) => {
          if (activeIdRef.current !== targetId) return;
          setMessages((prev) =>
            prev.some((m) => m.id === userMsg.id) ? prev : [...prev, userMsg],
          );
        },
        onThinking: (status) => {
          if (activeIdRef.current !== targetId) return;
          setThinkingStatus(status);
        },
        onTextDelta: (chunk) => {
          if (activeIdRef.current !== targetId) return;
          setThinkingStatus(null);
          setStreamingText((prev) => prev + chunk);
        },
        onToolStart: (tool) => {
          if (activeIdRef.current !== targetId) return;
          const via =
            tool.transport === "backend_service" ? "…" : " via /mcp…";
          setThinkingStatus(`Running ${tool.name}${via}`);
          setLiveTools((prev) => [
            ...prev,
            {
              id: tool.id,
              name: tool.name,
              transport: tool.transport,
              status: "running",
            },
          ]);
        },
        onToolResult: ({
          trace,
          preview,
          order,
        }: {
          trace: ToolCallTrace;
          preview: OrderPreview | null;
          order: OrderRecord | null;
        }) => {
          if (activeIdRef.current !== targetId) return;
          setLiveTools((prev) =>
            prev.map((t) =>
              t.id === trace.id
                ? {
                    ...t,
                    status: trace.ok ? "ok" : "error",
                    summary: trace.result_summary,
                    durationMs: trace.duration_ms,
                  }
                : t,
            ),
          );
          if (preview) setStreamingPreview(preview);
          if (order) setStreamingOrder(order);
        },
        onDone: (payload) => {
          receivedDone = true;
          if (activeIdRef.current === targetId) {
            setMessages((prev) => {
              const withoutDup = prev.filter(
                (m) =>
                  m.id !== payload.userMessage.id &&
                  m.id !== payload.assistantMessage.id,
              );
              return [...withoutDup, payload.userMessage, payload.assistantMessage];
            });
          }
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversation.id ? payload.conversation : c,
            ),
          );
          resetStreamDraft();
          void refreshCart();
          if (autoSpeak && activeIdRef.current === targetId) {
            speakText(payload.assistantMessage.content, voiceLang);
          }
          if (payload.assistantMessage.order) {
            onOrderPlaced?.();
          }
        },
        onError: (msg) => {
          streamHadError = true;
          if (activeIdRef.current === targetId) {
            setError(msg);
            setLastFailedPrompt(content);
          }
          void refreshAiStatus();
        },
      });

      // Stream recovery: if connection dropped before `done`, refetch persisted state
      if (
        !receivedDone &&
        !streamHadError &&
        !controller.signal.aborted &&
        targetId &&
        activeIdRef.current === targetId
      ) {
        await selectConversation(targetId, { preserveError: true });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // User stopped stream or switched chats; keep persisted messages synced
        if (targetId && activeIdRef.current === targetId && !userStoppedRef.current) {
          void selectConversation(targetId, { preserveError: true });
        }
      } else {
        if (!targetId || activeIdRef.current === targetId) {
          setError(
            err instanceof Error ? err.message : "Failed to reach Genie AI.",
          );
          setLastFailedPrompt(content);
        }
        void refreshAiStatus();
        if (targetId && activeIdRef.current === targetId) {
          void selectConversation(targetId, { preserveError: true });
        }
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        resetStreamDraft();
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const handleConfirmPreviewCard = async (preview: OrderPreview) => {
    const needsRenewed = preview.requires_renewed_confirmation;
    const checked = Boolean(renewedConfirmMap[preview.confirmation_id]);
    if (needsRenewed && !checked) {
      setError(
        "Check the renewed confirmation box before confirming this order over ₹2,000.",
      );
      return;
    }
    const confirmationText = needsRenewed
      ? `I explicitly confirm and re-confirm placing the order over ₹2,000 using confirmation_id ${preview.confirmation_id}.`
      : `Yes, I explicitly confirm placing the order using confirmation_id ${preview.confirmation_id}.`;
    await handleSend(confirmationText);
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
      {/* Saved Conversations Sidebar */}
      <aside className="tg-surface flex max-h-[76vh] flex-col rounded-3xl p-4">
        <button
          type="button"
          onClick={() => void handleNewChat()}
          className="tg-primary-btn inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold"
        >
          <MessageSquarePlus className="h-4 w-4" />
          New chat
        </button>

        <p className="mt-4 px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          Saved chats ({conversations.length})
        </p>

        <div className="mt-2 flex-1 space-y-1 overflow-y-auto pr-1">
          {conversations.length === 0 ? (
            <p className="px-2 py-4 text-xs text-[var(--muted-foreground)]">
              No saved chats yet. Start ordering to save your conversation.
            </p>
          ) : (
            conversations.map((c) => {
              const active = c.id === activeId;
              return (
                <div
                  key={c.id}
                  className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                    active
                      ? "bg-[var(--brand-soft)] font-semibold text-[var(--primary)]"
                      : "hover:bg-[var(--secondary)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void selectConversation(c.id)}
                    className="min-w-0 flex-1 cursor-pointer truncate text-left"
                  >
                    {c.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteChat(c.id)}
                    className="cursor-pointer p-1 opacity-50 hover:text-red-700 hover:opacity-100"
                    aria-label="Delete conversation"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Chat Pane */}
      <section className="tg-surface flex h-[76vh] min-h-[560px] flex-col rounded-3xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3.5">
          <div>
            <h1 className="font-display text-xl font-semibold">
              Genie AI Ordering Assistant
            </h1>
            <p className="text-xs text-[var(--muted-foreground)]">
              {formatProviderSubtitle(aiStatus)}
              <code className="font-mono font-semibold">/mcp</code> · English,
              Hindi & Hinglish
            </p>
          </div>
          <VoiceControls
            disabled={sending}
            autoSpeak={autoSpeak}
            onToggleAutoSpeak={() => {
              if (autoSpeak) stopSpeaking();
              setAutoSpeak((v) => !v);
            }}
            voiceLang={voiceLang}
            onChangeLang={setVoiceLang}
            session={voiceSession}
          />
        </div>

        {/* Honest AI provider reachability notice when no model server is reachable */}
        {aiStatus && !aiStatus.available && (
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
              <span>{aiStatus.note}</span>
            </div>
            <button
              type="button"
              onClick={() => void refreshAiStatus()}
              className="shrink-0 cursor-pointer rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
            >
              Recheck
            </button>
          </div>
        )}

        {/* Live SSE order status notification strip */}
        {orderNotifications.length > 0 && (
          <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] bg-[var(--brand-soft)]/70 px-4 py-2 text-xs text-[var(--primary)]">
            <div className="flex items-center gap-2 font-medium">
              <Bell className="h-3.5 w-3.5 shrink-0" />
              <span>{orderNotifications[0].message}</span>
            </div>
            {onDismissNotifications && (
              <button
                type="button"
                onClick={onDismissNotifications}
                className="cursor-pointer opacity-70 hover:opacity-100"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 && !sending && (
            <div className="mx-auto max-w-xl space-y-4 py-6 text-center">
              <p className="font-display text-2xl font-semibold text-[var(--foreground)]">
                What are you craving today?
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">
                I enforce your diet ({user.diet_preference || "any"}), excluded
                allergens ({user.allergens.join(", ") || "none"}), closed
                restaurants, and Haversine ETA before previewing any order.
                Try English, Hindi, Hinglish, or tap Voice above.
              </p>
              <div className="grid gap-2 text-left sm:grid-cols-2">
                {STARTER_PROMPTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void handleSend(p)}
                    className="tg-soft-btn cursor-pointer rounded-2xl p-3 text-xs leading-relaxed"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${
                msg.role === "user" ? "justify-end" : "justify-start"
              }`}
            >
              <div
                className={`max-w-[88%] space-y-2.5 rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  msg.role === "user"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border border-[var(--border)] bg-[var(--secondary)]/55 text-[var(--foreground)]"
                }`}
              >
                <div className="whitespace-pre-wrap">{msg.content}</div>

                {msg.role === "assistant" && isTtsSupported() && (
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => speakText(msg.content, voiceLang)}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--primary)]"
                    >
                      <Volume2 className="h-3 w-3" />
                      Read aloud
                    </button>
                  </div>
                )}

                {/* MCP Tool Call Traces */}
                {msg.tool_calls && msg.tool_calls.length > 0 && (
                  <div className="space-y-1 border-t border-[var(--border)]/70 pt-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedTools((prev) => ({
                          ...prev,
                          [msg.id]: !prev[msg.id],
                        }))
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--primary)]"
                    >
                      {expandedTools[msg.id] ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      <Wrench className="h-3 w-3" />
                      {msg.tool_calls.length} tool call(s)
                      {msg.tool_calls.some((t) => t.transport === "backend_service")
                        ? " (/mcp & backend)"
                        : " via /mcp"}
                    </button>
                    {expandedTools[msg.id] && (
                      <div className="space-y-1.5 pt-1">
                        {msg.tool_calls.map((t, i) => (
                          <div
                            key={`${t.id}-${i}`}
                            className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-2 font-mono font-semibold">
                              <span
                                className={
                                  t.ok ? "text-emerald-800" : "text-red-700"
                                }
                              >
                                {t.name}
                              </span>
                              <span className="text-[var(--muted-foreground)]">
                                {t.transport === "backend_service" ? "backend" : "/mcp"} · {t.duration_ms}ms
                              </span>
                            </div>
                            <p className="text-[var(--muted-foreground)]">
                              {t.result_summary}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Order Preview Confirmation Card */}
                {msg.preview && (
                  <div className="space-y-2 rounded-2xl border border-[var(--primary)]/35 bg-[var(--card)] p-3.5 text-xs">
                    <div className="flex items-center justify-between font-bold text-[var(--primary)]">
                      <span>Preview: {msg.preview.confirmation_id}</span>
                      <span>₹{msg.preview.total_rupees}</span>
                    </div>
                    <p className="inline-flex items-center gap-1 text-[var(--muted-foreground)]">
                      <Clock className="h-3 w-3" />
                      ETA {msg.preview.eta.total_minutes}m (
                      {msg.preview.eta.prep_minutes}m prep +{" "}
                      {msg.preview.eta.travel_minutes}m ride,{" "}
                      {msg.preview.eta.distance_km} km)
                    </p>
                    <p className="text-[var(--muted-foreground)]">
                      To: {msg.preview.delivery_address}
                    </p>
                    {msg.preview.requires_renewed_confirmation && (
                      <label className="flex cursor-pointer items-start gap-2 font-semibold text-amber-900">
                        <input
                          type="checkbox"
                          checked={Boolean(
                            renewedConfirmMap[msg.preview.confirmation_id],
                          )}
                          onChange={(e) =>
                            setRenewedConfirmMap((prev) => ({
                              ...prev,
                              [msg.preview!.confirmation_id]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-[var(--primary)]"
                        />
                        Renewed confirmation (total exceeds ₹2,000)
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void handleConfirmPreviewCard(msg.preview!)}
                      className="tg-primary-btn cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-semibold"
                    >
                      Confirm & place this order
                    </button>
                  </div>
                )}

                {/* Inline Order Card */}
                {msg.order && (
                  <div className="space-y-1 rounded-2xl border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950">
                    <p className="inline-flex items-center gap-1.5 font-bold">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                      Order {msg.order.id} —{" "}
                      {msg.order.status.replace(/_/g, " ")}
                    </p>
                    <p>
                      ₹{msg.order.total_rupees} · ETA {msg.order.eta_minutes}m ·{" "}
                      {msg.order.delivery_address}
                    </p>
                  </div>
                )}
              </div>
            </div>
          ))}

          {/* Live Streaming Assistant Draft */}
          {sending && (
            <div className="flex justify-start">
              <div className="max-w-[88%] space-y-2.5 rounded-2xl border border-[var(--border)] bg-[var(--secondary)]/55 px-4 py-3 text-sm leading-relaxed text-[var(--foreground)]">
                {thinkingStatus && (
                  <p className="inline-flex items-center gap-2 text-xs font-medium text-[var(--primary)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {thinkingStatus}
                  </p>
                )}

                {liveTools.length > 0 && (
                  <div className="space-y-1">
                    {liveTools.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="inline-flex items-center gap-1.5 font-mono font-semibold">
                          {t.status === "running" ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--primary)]" />
                          ) : t.status === "ok" ? (
                            <CheckCircle2 className="h-3 w-3 text-emerald-700" />
                          ) : (
                            <AlertCircle className="h-3 w-3 text-red-700" />
                          )}
                          {t.name}
                        </span>
                        <span className="text-[var(--muted-foreground)]">
                          {t.summary ?? "Executing…"}
                          {t.durationMs != null ? ` · ${t.durationMs}ms` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {streamingText && (
                  <div className="whitespace-pre-wrap">
                    {streamingText}
                    <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-[var(--primary)] align-middle" />
                  </div>
                )}

                {streamingPreview && (
                  <p className="text-xs font-semibold text-[var(--primary)]">
                    Preview ready: {streamingPreview.confirmation_id} (₹
                    {streamingPreview.total_rupees})
                  </p>
                )}
                {streamingOrder && (
                  <p className="text-xs font-semibold text-emerald-800">
                    Order placed: {streamingOrder.id} ({streamingOrder.status})
                  </p>
                )}
              </div>
            </div>
          )}

          {voiceError && (
            <div className="flex items-start justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950">
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="cursor-pointer opacity-70 hover:opacity-100"
                aria-label="Dismiss voice notice"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {error && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-900">
              <span>{error}</span>
              {lastFailedPrompt && !sending && (
                <button
                  type="button"
                  onClick={() => void handleSend(lastFailedPrompt)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-red-300 bg-white px-3 py-1 font-semibold text-red-800 hover:bg-red-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </button>
              )}
            </div>
          )}
          <div ref={endRef} />
        </div>

        <VoicePermissionPanel session={voiceSession} />
        <VoiceListeningBar session={voiceSession} voiceLang={voiceLang} />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="flex items-center gap-2 border-t border-[var(--border)] p-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Genie in English, Hindi, or Hinglish (or tap Voice)…"
            className="flex-1 rounded-full border border-[var(--input)] bg-[var(--background)] px-4 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
          />
          {sending ? (
            <button
              type="button"
              onClick={handleStopStream}
              className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-red-700 text-white"
              aria-label="Stop response"
              title="Stop streaming"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="tg-primary-btn inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </form>
      </section>
    </div>
  );
}
