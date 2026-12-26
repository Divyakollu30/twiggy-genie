import {
  type AiProviderMode,
  LOCAL_ENGINE_MODEL,
  type ResolvedAiProvider,
  getAiProviderMode,
  getGeminiClient,
  getGeminiModel,
  getGeminiThinkingLevel,
  getLlmTimeoutMs,
  getOllamaBaseUrl,
  getOllamaModel,
  getSelfHostedApiKey,
  getSelfHostedBaseUrl,
  getSelfHostedModel,
  isGeminiConfigured,
  isOllamaExplicitlyConfigured,
} from "./env.ts";

export interface LlmToolDeclaration {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmFunctionCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmRoundMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: LlmFunctionCall[];
}

export interface LlmRoundResult {
  provider: ResolvedAiProvider;
  model: string;
  interactionId: string | null;
  functionCalls: LlmFunctionCall[];
  roundText: string;
}

export interface AiProviderStatus {
  mode: AiProviderMode;
  active_provider: ResolvedAiProvider | null;
  active_model: string | null;
  available: boolean;
  providers: {
    local: {
      configured: boolean;
      reachable: boolean;
      model: string;
    };
    ollama: {
      configured: boolean;
      reachable: boolean;
      base_url: string;
      model: string;
    };
    openai_compatible: {
      configured: boolean;
      reachable: boolean;
      model: string;
    };
    gemini: {
      configured: boolean;
      model: string;
    };
  };
  note: string;
}

export class ProviderError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  provider?: ResolvedAiProvider;

  constructor(
    message: string,
    status = 502,
    code = "AI_PROVIDER_ERROR",
    retryable = false,
    provider?: ResolvedAiProvider,
  ) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.provider = provider;
  }
}

export function classifyProviderError(
  err: unknown,
  model = getGeminiModel(),
  provider: ResolvedAiProvider = "gemini",
): ProviderError {
  if (err instanceof ProviderError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  const statusHint =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (lower.includes("stream cancelled by client") || lower.includes("client aborted")) {
    return new ProviderError(
      "Request cancelled by client.",
      499,
      "CLIENT_CANCELLED",
      false,
      provider,
    );
  }
  if (lower.includes("gemini_api_key is not configured") || lower.includes("missing api key")) {
    return new ProviderError(
      "GEMINI_API_KEY is not configured. Configure Ollama (AI_PROVIDER=ollama), a self-hosted endpoint (SELF_HOSTED_LLM_BASE_URL), or optional GEMINI_API_KEY.",
      503,
      "GEMINI_NOT_CONFIGURED",
      false,
      provider,
    );
  }
  if (
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("deadline_exceeded") ||
    lower.includes("aborted")
  ) {
    return new ProviderError(
      `AI request timed out while waiting for ${provider} model "${model}". Please retry or increase LLM_TIMEOUT_MS.`,
      504,
      provider === "gemini" ? "GEMINI_TIMEOUT" : "PROVIDER_TIMEOUT",
      true,
      provider,
    );
  }
  if (provider === "ollama" && (lower.includes("econnrefused") || lower.includes("fetch failed") || lower.includes("failed to fetch"))) {
    return new ProviderError(
      `Could not reach Ollama at ${getOllamaBaseUrl()}. Start Ollama locally (\`ollama serve\`) and pull model "${model}" (\`ollama pull ${model}\`). Note: cloud preview environments cannot reach Ollama on your personal laptop; run Twiggy Genie and Ollama together locally in VS Code.`,
      503,
      "OLLAMA_UNREACHABLE",
      false,
      "ollama",
    );
  }
  if (provider === "openai_compatible" && (lower.includes("econnrefused") || lower.includes("fetch failed"))) {
    return new ProviderError(
      "Could not reach your configured self-hosted model endpoint. Verify SELF_HOSTED_LLM_BASE_URL is running and reachable from this server.",
      503,
      "SELF_HOSTED_UNREACHABLE",
      false,
      "openai_compatible",
    );
  }
  if (
    statusHint === 401 ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("invalid api key")
  ) {
    return new ProviderError(
      provider === "gemini"
        ? "Gemini API rejected the configured GEMINI_API_KEY. Verify your key in environment variables or Settings > Secrets."
        : "Your self-hosted model endpoint rejected the API key (HTTP 401).",
      401,
      "API_KEY_INVALID",
      false,
      provider,
    );
  }
  if (statusHint === 403 || lower.includes("permission_denied") || lower.includes("forbidden")) {
    return new ProviderError(
      provider === "gemini"
        ? "Gemini API denied permission for this GEMINI_API_KEY or model. Check key permissions and billing in Google AI Studio."
        : "Model endpoint denied permission (HTTP 403).",
      403,
      "PERMISSION_DENIED",
      false,
      provider,
    );
  }
  if (statusHint === 429 || lower.includes("resource_exhausted") || lower.includes("rate limit") || lower.includes("quota")) {
    return new ProviderError(
      provider === "gemini"
        ? "Gemini API quota or rate limit exceeded (HTTP 429). Wait briefly, switch to Ollama / self-hosted LLM, or check your key quota."
        : "Model endpoint rate limit exceeded (HTTP 429). Please retry shortly.",
      429,
      "RESOURCE_EXHAUSTED",
      true,
      provider,
    );
  }
  if (statusHint === 404 || lower.includes("not_found") || (lower.includes("model") && lower.includes("not found"))) {
    return new ProviderError(
      provider === "ollama"
        ? `Ollama model "${model}" was not found. Pull it with \`ollama pull ${model}\` or update OLLAMA_MODEL.`
        : `${provider === "gemini" ? "Gemini" : "Self-hosted"} model "${model}" was not found or is unavailable. Check your model environment variable.`,
      404,
      "MODEL_NOT_FOUND",
      false,
      provider,
    );
  }
  if (
    statusHint === 503 ||
    statusHint === 500 ||
    statusHint === 502 ||
    lower.includes("service_unavailable") ||
    lower.includes("high demand") ||
    lower.includes("unavailable") ||
    lower.includes("overloaded") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("network")
  ) {
    return new ProviderError(
      `${provider} is temporarily unavailable (${rawMessage.slice(0, 140)}). Please try again shortly.`,
      503,
      provider === "gemini" ? "GEMINI_UNAVAILABLE" : "PROVIDER_UNAVAILABLE",
      true,
      provider,
    );
  }
  return new ProviderError(
    `AI request failed (${provider}): ${rawMessage.slice(0, 220)}`,
    502,
    provider === "gemini" ? "GEMINI_ERROR" : "AI_PROVIDER_ERROR",
    false,
    provider,
  );
}

async function probeOllamaReachable(timeoutMs = 700): Promise<boolean> {
  const baseUrl = getOllamaBaseUrl();
  if (!baseUrl) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function isLoopbackUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

function formatOllamaUnreachableMessage(baseUrl: string, model: string): string {
  const localNote = isLoopbackUrl(baseUrl)
    ? " If you are viewing this app inside AI Studio's cloud preview, localhost/127.0.0.1 points to the cloud container—not your personal computer. Run Twiggy Genie and Ollama together locally in VS Code."
    : " Confirm that the Ollama server URL is online and reachable from this backend.";
  return `Ollama is unavailable at ${baseUrl} (model "${model}"). No Gemini API key is required for local Ollama: install/start Ollama (\`ollama serve\`) and pull the model (\`ollama pull ${model}\`).${localNote}`;
}

async function probeOpenAiCompatibleReachable(
  baseUrl: string,
  timeoutMs = 1000,
): Promise<boolean> {
  const trimmed = baseUrl.replace(/\/$/, "");
  const modelsUrl = trimmed.endsWith("/chat/completions")
    ? trimmed.replace(/\/chat\/completions$/, "/models")
    : `${trimmed}/models`;
  const headers: Record<string, string> = {};
  const apiKey = getSelfHostedApiKey();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(modelsUrl, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    // Any HTTP response except 5xx confirms the endpoint host is reachable;
    // a server lacking /models (404/405) may still serve /chat/completions.
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveActiveProvider(): Promise<{
  provider: ResolvedAiProvider;
  model: string;
}> {
  const mode = getAiProviderMode();

  if (mode === "ollama") {
    const baseUrl = getOllamaBaseUrl();
    const model = getOllamaModel();
    if (!baseUrl) {
      throw new ProviderError(
        "OLLAMA_BASE_URL is invalid. Use a valid http:// or https:// URL, or leave it blank to use the default http://127.0.0.1:11434.",
        503,
        "OLLAMA_CONFIG_INVALID",
        false,
        "ollama",
      );
    }
    const reachable = await probeOllamaReachable(1200);
    if (!reachable) {
      throw new ProviderError(
        formatOllamaUnreachableMessage(baseUrl, model),
        503,
        "OLLAMA_UNREACHABLE",
        false,
        "ollama",
      );
    }
    return { provider: "ollama", model };
  }

  if (mode === "openai_compatible") {
    const baseUrl = getSelfHostedBaseUrl();
    if (!baseUrl) {
      throw new ProviderError(
        "SELF_HOSTED_LLM_BASE_URL is not configured or invalid. Set it to an OpenAI-compatible base URL (e.g. http://127.0.0.1:1234/v1). SELF_HOSTED_LLM_API_KEY is optional.",
        503,
        "SELF_HOSTED_NOT_CONFIGURED",
        false,
        "openai_compatible",
      );
    }
    const reachable = await probeOpenAiCompatibleReachable(baseUrl, 1200);
    if (!reachable) {
      throw new ProviderError(
        `Your self-hosted model endpoint at ${baseUrl} is unreachable. Start the server or verify the URL is reachable from this backend.`,
        503,
        "SELF_HOSTED_UNREACHABLE",
        false,
        "openai_compatible",
      );
    }
    return { provider: "openai_compatible", model: getSelfHostedModel() };
  }

  if (mode === "gemini") {
    if (!isGeminiConfigured()) {
      throw new ProviderError(
        "AI_PROVIDER is set to gemini, but GEMINI_API_KEY is not configured. Leave AI_PROVIDER unset (or set AI_PROVIDER=local) to use the built-in ordering engine with no API key.",
        503,
        "GEMINI_NOT_CONFIGURED",
        false,
        "gemini",
      );
    }
    return { provider: "gemini", model: getGeminiModel() };
  }

  // Default ("local"): independent built-in rule-based ordering engine.
  // Never requires API keys and never silently falls back to Gemini.
  return { provider: "local", model: LOCAL_ENGINE_MODEL };
}

export async function getAiProviderStatus(): Promise<AiProviderStatus> {
  const mode = getAiProviderMode();
  const ollamaUrl = getOllamaBaseUrl();
  const ollamaReachable =
    mode === "ollama" && ollamaUrl ? await probeOllamaReachable(700) : false;
  const selfHostedUrl = getSelfHostedBaseUrl();
  const selfHostedConfigured = Boolean(selfHostedUrl);
  const selfHostedReachable =
    mode === "openai_compatible" && selfHostedUrl
      ? await probeOpenAiCompatibleReachable(selfHostedUrl, 700)
      : false;
  const geminiConfigured = isGeminiConfigured();

  let activeProvider: ResolvedAiProvider | null = null;
  let activeModel: string | null = null;
  let available = false;
  let note = "";

  try {
    const resolved = await resolveActiveProvider();
    activeProvider = resolved.provider;
    activeModel = resolved.model;
    if (resolved.provider === "local") {
      available = true;
      note =
        "Running Twiggy Genie's built-in rule-based ordering engine connected to /mcp and backend tools. No API keys required (not a generative AI model).";
    } else if (resolved.provider === "ollama") {
      available = true;
      note = `Connected to Ollama (${resolved.model}) at ${ollamaUrl}. No API keys required.`;
    } else if (resolved.provider === "openai_compatible") {
      available = true;
      note = `Connected to self-hosted OpenAI-compatible endpoint (${resolved.model}). No Gemini API key required.`;
    } else {
      available = true;
      note = `Using explicitly selected Gemini provider (${resolved.model}).`;
    }
  } catch (err) {
    note = err instanceof Error ? err.message : "Selected AI provider is unavailable.";
  }

  return {
    mode,
    active_provider: activeProvider,
    active_model: activeModel,
    available,
    providers: {
      local: {
        configured: true,
        reachable: true,
        model: LOCAL_ENGINE_MODEL,
      },
      ollama: {
        configured: mode === "ollama" || isOllamaExplicitlyConfigured(),
        reachable: ollamaReachable,
        base_url: ollamaUrl || "http://127.0.0.1:11434",
        model: getOllamaModel(),
      },
      openai_compatible: {
        configured: selfHostedConfigured,
        reachable: selfHostedReachable,
        model: getSelfHostedModel(),
      },
      gemini: {
        configured: geminiConfigured,
        model: getGeminiModel(),
      },
    },
    note,
  };
}

function toOpenAiTools(tools: LlmToolDeclaration[]) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function toOpenAiMessages(systemInstruction: string, messages: LlmRoundMessage[]) {
  const out: Array<Record<string, unknown>> = [
    { role: "system", content: systemInstruction },
  ];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: m.content || "",
      };
      if (m.toolCalls && m.toolCalls.length > 0) {
        entry.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        }));
      }
      out.push(entry);
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId,
        name: m.toolName,
        content: m.content,
      });
    }
  }
  return out;
}

function parseJsonArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function createCombinedAbort(parentSignal: AbortSignal | undefined, timeoutMs: number) {
  const roundAbort = new AbortController();
  const onParentAbort = () =>
    roundAbort.abort(parentSignal?.reason ?? new Error("Stream cancelled by client."));
  if (parentSignal) {
    if (parentSignal.aborted) {
      throw new ProviderError("Stream cancelled by client.", 499, "CLIENT_CANCELLED", false);
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    roundAbort.abort(new Error(`AI request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: roundAbort.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function streamOllamaRound(params: {
  model: string;
  systemInstruction: string;
  messages: LlmRoundMessage[];
  tools: LlmToolDeclaration[];
  clientSignal?: AbortSignal;
  onTextDelta: (text: string) => void;
}): Promise<LlmRoundResult> {
  const baseUrl = getOllamaBaseUrl();
  if (!baseUrl) {
    throw new ProviderError(
      "OLLAMA_BASE_URL is invalid.",
      503,
      "OLLAMA_CONFIG_INVALID",
      false,
      "ollama",
    );
  }

  const timeoutMs = getLlmTimeoutMs();
  const { signal, cleanup } = createCombinedAbort(params.clientSignal, timeoutMs);

  const ollamaMessages = params.messages.map((m) => {
    if (m.role === "assistant" && m.toolCalls?.length) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.toolCalls.map((tc) => ({
          function: {
            name: tc.name,
            arguments: tc.arguments ?? {},
          },
        })),
      };
    }
    if (m.role === "tool") {
      return {
        role: "tool",
        content: m.content,
      };
    }
    return { role: m.role, content: m.content };
  });

  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: params.model,
        stream: true,
        messages: [
          { role: "system", content: params.systemInstruction },
          ...ollamaMessages,
        ],
        tools: toOpenAiTools(params.tools),
      }),
      signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      const err = Object.assign(new Error(errText || `Ollama HTTP ${res.status}`), {
        status: res.status,
      });
      throw classifyProviderError(err, params.model, "ollama");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let roundText = "";
    const functionCalls: LlmFunctionCall[] = [];
    let callCounter = 0;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let chunk: {
        error?: string;
        message?: {
          content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: unknown };
          }>;
        };
      };
      try {
        chunk = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (chunk.error) {
        throw classifyProviderError(new Error(chunk.error), params.model, "ollama");
      }
      const deltaText = chunk.message?.content;
      if (typeof deltaText === "string" && deltaText.length > 0) {
        roundText += deltaText;
        params.onTextDelta(deltaText);
      }
      if (Array.isArray(chunk.message?.tool_calls)) {
        for (const tc of chunk.message.tool_calls) {
          const name = tc.function?.name;
          if (!name) continue;
          callCounter += 1;
          functionCalls.push({
            id: tc.id || `ollama_tc_${Date.now()}_${callCounter}`,
            name,
            arguments: parseJsonArgs(tc.function?.arguments),
          });
        }
      }
    };

    while (true) {
      if (params.clientSignal?.aborted) {
        throw new ProviderError("Stream cancelled by client.", 499, "CLIENT_CANCELLED", false, "ollama");
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    }
    if (buffer.trim()) handleLine(buffer);

    return {
      provider: "ollama",
      model: params.model,
      interactionId: null,
      functionCalls,
      roundText,
    };
  } catch (err) {
    if (params.clientSignal?.aborted) {
      throw new ProviderError("Stream cancelled by client.", 499, "CLIENT_CANCELLED", false, "ollama");
    }
    throw classifyProviderError(err, params.model, "ollama");
  } finally {
    cleanup();
  }
}

export async function streamOpenAiCompatibleRound(params: {
  model: string;
  systemInstruction: string;
  messages: LlmRoundMessage[];
  tools: LlmToolDeclaration[];
  clientSignal?: AbortSignal;
  onTextDelta: (text: string) => void;
}): Promise<LlmRoundResult> {
  const baseUrl = getSelfHostedBaseUrl();
  if (!baseUrl) {
    throw new ProviderError(
      "SELF_HOSTED_LLM_BASE_URL is not configured or invalid.",
      503,
      "SELF_HOSTED_NOT_CONFIGURED",
      false,
      "openai_compatible",
    );
  }

  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const apiKey = getSelfHostedApiKey();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const timeoutMs = getLlmTimeoutMs();
  const { signal, cleanup } = createCombinedAbort(params.clientSignal, timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: params.model,
        stream: true,
        messages: toOpenAiMessages(params.systemInstruction, params.messages),
        tools: toOpenAiTools(params.tools),
      }),
      signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      const err = Object.assign(
        new Error(errText || `Self-hosted LLM HTTP ${res.status}`),
        { status: res.status },
      );
      throw classifyProviderError(err, params.model, "openai_compatible");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let roundText = "";
    const toolAcc = new Map<number, { id: string; name: string; argsRaw: string }>();

    const handleBlock = (block: string) => {
      for (const rawLine of block.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let parsed: {
          error?: { message?: string };
          choices?: Array<{
            delta?: {
              content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }
        if (parsed.error?.message) {
          throw classifyProviderError(
            new Error(parsed.error.message),
            params.model,
            "openai_compatible",
          );
        }
        const delta = parsed.choices?.[0]?.delta;
        if (typeof delta?.content === "string" && delta.content.length > 0) {
          roundText += delta.content;
          params.onTextDelta(delta.content);
        }
        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const current = toolAcc.get(idx) ?? {
              id: tc.id || `llm_tc_${Date.now()}_${idx}`,
              name: "",
              argsRaw: "",
            };
            if (tc.id) current.id = tc.id;
            if (tc.function?.name) current.name += tc.function.name;
            if (tc.function?.arguments) current.argsRaw += tc.function.arguments;
            toolAcc.set(idx, current);
          }
        }
      }
    };

    while (true) {
      if (params.clientSignal?.aborted) {
        throw new ProviderError(
          "Stream cancelled by client.",
          499,
          "CLIENT_CANCELLED",
          false,
          "openai_compatible",
        );
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) handleBlock(part);
    }
    if (buffer.trim()) handleBlock(buffer);

    const functionCalls: LlmFunctionCall[] = Array.from(toolAcc.entries())
      .sort(([a], [b]) => a - b)
      .filter(([, tc]) => Boolean(tc.name))
      .map(([, tc]) => ({
        id: tc.id,
        name: tc.name,
        arguments: parseJsonArgs(tc.argsRaw),
      }));

    return {
      provider: "openai_compatible",
      model: params.model,
      interactionId: null,
      functionCalls,
      roundText,
    };
  } catch (err) {
    if (params.clientSignal?.aborted) {
      throw new ProviderError(
        "Stream cancelled by client.",
        499,
        "CLIENT_CANCELLED",
        false,
        "openai_compatible",
      );
    }
    throw classifyProviderError(err, params.model, "openai_compatible");
  } finally {
    cleanup();
  }
}

export async function streamGeminiRound(params: {
  model: string;
  systemInstruction: string;
  inputPayload: unknown;
  previousInteractionId?: string;
  tools: LlmToolDeclaration[];
  clientSignal?: AbortSignal;
  onTextDelta: (text: string) => void;
  onThinking: (status: string) => void;
}): Promise<LlmRoundResult> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new ProviderError(
      "GEMINI_API_KEY is not configured. Configure Ollama (AI_PROVIDER=ollama), a self-hosted endpoint, or optional GEMINI_API_KEY.",
      503,
      "GEMINI_NOT_CONFIGURED",
      false,
      "gemini",
    );
  }

  const timeoutMs = getLlmTimeoutMs();
  const { signal, cleanup } = createCombinedAbort(params.clientSignal, timeoutMs);

  try {
    const thinkingLevel = getGeminiThinkingLevel();
    const stream = await ai.interactions.create(
      {
        model: params.model,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        input: params.inputPayload as any,
        previous_interaction_id: params.previousInteractionId,
        system_instruction: params.systemInstruction,
        tools: params.tools,
        ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
        stream: true,
      },
      { signal },
    );

    let interactionId: string | null = null;
    let roundText = "";
    const functionCalls: LlmFunctionCall[] = [];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const rawEvent of stream as AsyncIterable<any>) {
      if (params.clientSignal?.aborted) {
        throw new ProviderError("Stream cancelled by client.", 499, "CLIENT_CANCELLED", false, "gemini");
      }
      if (signal.aborted) {
        throw new ProviderError(
          `Gemini request timed out after ${timeoutMs}ms.`,
          504,
          "GEMINI_TIMEOUT",
          true,
          "gemini",
        );
      }

      const eventType = rawEvent?.event_type;
      if (eventType === "error") {
        const errCode = String(rawEvent?.error?.code ?? "GEMINI_ERROR");
        const errMsg = String(rawEvent?.error?.message ?? "Upstream Gemini stream error.");
        throw classifyProviderError(new Error(`${errCode}: ${errMsg}`), params.model, "gemini");
      }
      if (
        (eventType === "interaction.created" ||
          eventType === "interaction.completed") &&
        rawEvent?.interaction?.id
      ) {
        interactionId = String(rawEvent.interaction.id);
      }

      if (eventType === "step.delta") {
        const delta = rawEvent?.delta;
        if (delta?.type === "text" && typeof delta.text === "string" && delta.text.length > 0) {
          roundText += delta.text;
          params.onTextDelta(delta.text);
        } else if (delta?.type === "thought_summary" || delta?.type === "thought") {
          const t =
            typeof delta.text === "string"
              ? delta.text
              : typeof delta.summary === "string"
                ? delta.summary
                : "";
          if (t) params.onThinking(t.slice(0, 140));
        }
      }

      if (eventType === "step.stop" && rawEvent?.step?.type === "function_call") {
        const st = rawEvent.step;
        if (typeof st.id === "string" && typeof st.name === "string") {
          if (!functionCalls.some((f) => f.id === st.id)) {
            functionCalls.push({
              id: st.id,
              name: st.name,
              arguments: parseJsonArgs(st.arguments),
            });
          }
        }
      }

      if (eventType === "interaction.completed" && Array.isArray(rawEvent?.interaction?.steps)) {
        for (const st of rawEvent.interaction.steps) {
          if (
            st?.type === "function_call" &&
            typeof st.id === "string" &&
            typeof st.name === "string" &&
            !functionCalls.some((f) => f.id === st.id)
          ) {
            functionCalls.push({
              id: st.id,
              name: st.name,
              arguments: parseJsonArgs(st.arguments),
            });
          }
        }
      }
    }

    return {
      provider: "gemini",
      model: params.model,
      interactionId,
      functionCalls,
      roundText,
    };
  } catch (err) {
    if (params.clientSignal?.aborted) {
      throw new ProviderError("Stream cancelled by client.", 499, "CLIENT_CANCELLED", false, "gemini");
    }
    throw classifyProviderError(err, params.model, "gemini");
  } finally {
    cleanup();
  }
}
